// Shonicl WebRTC Audio & Video Calling Module (1-to-1 & Group Mesh)
window.ShoniclCall = (() => {
  let socket = null;
  let iceServers = [{ urls: 'stun:stun.l.google.com:19302' }];
  let localStream = null;
  let currentCall = null; // { callId, chatId, type, isGroup, peerName, peerColor }
  let peers = new Map(); // userId -> RTCPeerConnection
  let callTimer = null;
  let seconds = 0;
  let muted = false;
  let videoOff = false;
  let facingMode = 'user';
  let ringInterval = null;
  let audioCtx = null;
  let callbacks = {};

  function configure(sock, cb) {
    socket = sock;
    callbacks = cb || {};
  }

  function setIceServers(servers) {
    if (Array.isArray(servers) && servers.length) iceServers = servers;
  }

  function playRing(isIncoming) {
    stopRing();
    try {
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      const beep = () => {
        if (!audioCtx) return;
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.value = isIncoming ? 520 : 440;
        gain.gain.setValueAtTime(0.001, audioCtx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.08, audioCtx.currentTime + 0.04);
        gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.55);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start();
        osc.stop(audioCtx.currentTime + 0.6);
      };
      beep();
      ringInterval = setInterval(beep, isIncoming ? 1400 : 2200);
    } catch {}
    if (isIncoming && window.ShoniclNative?.vibrate) {
      try { window.ShoniclNative.vibrate(450); } catch {}
    }
  }

  function stopRing() {
    if (ringInterval) {
      clearInterval(ringInterval);
      ringInterval = null;
    }
    if (audioCtx) {
      try { audioCtx.close(); } catch {}
      audioCtx = null;
    }
  }

  function startTimer() {
    stopTimer();
    seconds = 0;
    callTimer = setInterval(() => {
      seconds += 1;
      const m = String(Math.floor(seconds / 60)).padStart(2, '0');
      const s = String(seconds % 60).padStart(2, '0');
      callbacks.onTimer?.(`${m}:${s}`);
    }, 1000);
  }

  function stopTimer() {
    if (callTimer) {
      clearInterval(callTimer);
      callTimer = null;
    }
  }

  async function acquireMedia(type) {
    if (localStream) return localStream;
    localStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: type === 'video' ? { facingMode, width: { ideal: 640 }, height: { ideal: 480 } } : false
    });
    muted = false;
    videoOff = type !== 'video';
    callbacks.onLocalStream?.(localStream);
    return localStream;
  }

  function createPeer(remoteUserId) {
    if (peers.has(remoteUserId)) return peers.get(remoteUserId);
    const pc = new RTCPeerConnection({ iceServers });
    if (localStream) {
      localStream.getTracks().forEach((t) => pc.addTrack(t, localStream));
    }

    pc.onicecandidate = (e) => {
      if (e.candidate && currentCall && socket) {
        socket.emit('call:ice', {
          callId: currentCall.callId,
          targetUserId: remoteUserId,
          candidate: e.candidate
        });
      }
    };

    pc.ontrack = (e) => {
      const stream = e.streams[0];
      if (stream) callbacks.onRemoteStream?.(remoteUserId, stream);
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') {
        stopRing();
        callbacks.onState?.('Connected');
        if (!callTimer) startTimer();
      } else if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
        callbacks.onState?.('Reconnecting...');
      }
    };

    peers.set(remoteUserId, pc);
    return pc;
  }

  async function startCall({ chatId, type, peerName, peerColor, isGroup, targetIds }) {
    if (!socket) throw new Error('Server se connected nahi hain.');
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Mic/Camera access is device/browser mein available nahi hai.');
    }
    await acquireMedia(type);
    currentCall = { callId: null, chatId, type, peerName, peerColor, isGroup };
    callbacks.onShowCall?.({ ...currentCall, direction: 'outgoing', state: 'Calling...' });
    playRing(false);

    socket.emit('call:initiate', { chatId, type, targetIds }, (res) => {
      if (!res || res.error) {
        callbacks.onToast?.(res?.error || 'Call start nahi ho saki');
        cleanup();
        return;
      }
      currentCall.callId = res.callId;
      callbacks.onState?.('Ringing...');
    });
  }

  function handleIncoming(data) {
    if (currentCall) {
      socket.emit('call:reject', { callId: data.callId, reason: 'busy' });
      return;
    }
    currentCall = {
      callId: data.callId,
      chatId: data.chatId,
      type: data.type,
      isGroup: data.isGroup,
      peerName: data.chatName || data.caller?.displayName || 'Family Member',
      peerColor: data.caller?.avatarColor || '#D32F2F'
    };
    callbacks.onShowCall?.({
      ...currentCall,
      direction: 'incoming',
      state: data.type === 'video' ? 'Incoming Video Call' : 'Incoming Audio Call'
    });
    playRing(true);
  }

  async function acceptIncoming() {
    if (!currentCall) return;
    stopRing();
    try {
      await acquireMedia(currentCall.type);
      callbacks.onAccepted?.();
      callbacks.onState?.('Connecting...');
      socket.emit('call:accept', { callId: currentCall.callId });
    } catch (err) {
      callbacks.onToast?.('Mic/Camera permission zaroori hai: ' + err.message);
      rejectIncoming();
    }
  }

  function rejectIncoming() {
    stopRing();
    if (currentCall?.callId && socket) {
      socket.emit('call:reject', { callId: currentCall.callId, reason: 'declined' });
    }
    cleanup();
  }

  async function handlePeers({ callId, peers: peerList }) {
    if (!currentCall || currentCall.callId !== callId) return;
    for (const p of peerList || []) {
      const pc = createPeer(p.userId);
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      socket.emit('call:offer', { callId, targetUserId: p.userId, sdp: offer });
    }
  }

  async function handleOffer({ callId, fromUserId, sdp }) {
    if (!currentCall || currentCall.callId !== callId) return;
    stopRing();
    const pc = createPeer(fromUserId);
    await pc.setRemoteDescription(new RTCSessionDescription(sdp));
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    socket.emit('call:answer', { callId, targetUserId: fromUserId, sdp: answer });
  }

  async function handleAnswer({ callId, fromUserId, sdp }) {
    if (!currentCall || currentCall.callId !== callId) return;
    const pc = peers.get(fromUserId);
    if (pc) await pc.setRemoteDescription(new RTCSessionDescription(sdp));
  }

  async function handleIce({ callId, fromUserId, candidate }) {
    if (!currentCall || currentCall.callId !== callId) return;
    const pc = peers.get(fromUserId);
    if (pc && candidate) {
      try { await pc.addIceCandidate(new RTCIceCandidate(candidate)); } catch {}
    }
  }

  function handleParticipantLeft({ userId }) {
    const pc = peers.get(userId);
    if (pc) {
      pc.close();
      peers.delete(userId);
    }
    callbacks.onRemoveRemote?.(userId);
  }

  function endCall() {
    if (currentCall?.callId && socket) {
      socket.emit('call:end', { callId: currentCall.callId });
    }
    cleanup();
  }

  function toggleMute() {
    if (!localStream) return false;
    muted = !muted;
    localStream.getAudioTracks().forEach((t) => { t.enabled = !muted; });
    return muted;
  }

  function toggleVideo() {
    if (!localStream) return true;
    videoOff = !videoOff;
    localStream.getVideoTracks().forEach((t) => { t.enabled = !videoOff; });
    return videoOff;
  }

  async function flipCamera() {
    if (!localStream || currentCall?.type !== 'video') return;
    facingMode = facingMode === 'user' ? 'environment' : 'user';
    try {
      const newStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode } });
      const newTrack = newStream.getVideoTracks()[0];
      const oldTrack = localStream.getVideoTracks()[0];
      if (oldTrack) {
        localStream.removeTrack(oldTrack);
        oldTrack.stop();
      }
      localStream.addTrack(newTrack);
      for (const pc of peers.values()) {
        const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
        if (sender) sender.replaceTrack(newTrack);
      }
      callbacks.onLocalStream?.(localStream);
    } catch {}
  }

  function cleanup() {
    stopRing();
    stopTimer();
    for (const pc of peers.values()) {
      try { pc.close(); } catch {}
    }
    peers.clear();
    if (localStream) {
      localStream.getTracks().forEach((t) => t.stop());
      localStream = null;
    }
    currentCall = null;
    callbacks.onCallClosed?.();
  }

  return {
    configure,
    setIceServers,
    startCall,
    handleIncoming,
    acceptIncoming,
    rejectIncoming,
    handlePeers,
    handleOffer,
    handleAnswer,
    handleIce,
    handleParticipantLeft,
    handleEnded: cleanup,
    endCall,
    toggleMute,
    toggleVideo,
    flipCamera,
    isInCall: () => Boolean(currentCall)
  };
})();
