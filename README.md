# Shonicl Server (Saudi Arabia +966 & Pakistan +92 OTP Login)

Yeh Shonicl Private Family Messenger ka complete backend server hai. Is se aap:
- **Saudi Arabia (`+966`)** aur **Pakistan (`+92`)** numbers par **SMS OTP login** chala sakte hain
- **Real-time family chats, groups, status, voice notes, aur audio/video call signaling** chala sakte hain
- Isi server URL ko apne **APK** ke andar permanently connect kar sakte hain

## 1. Free Hosting par Live URL Link Kaise Banayein (Render.com)
1. Is folder (`shonicl-server`) ko apne **GitHub** account par upload karein (naya private ya public repo bana kar).
2. [Render.com](https://render.com) par account banayein → **New +** → **Blueprint** ya **Web Service** → apna repo select karein.
3. `render.yaml` pehle se mojood hai — Deploy dabayein!
4. 1–2 minute mein aap ko apna **live URL link** mil jayega, misaal ke taur par:
   `https://shonicl-family-server.onrender.com`

## 2. Real SIM SMS OTP Enable Karna (Twilio ya Unifonic)
Default mein `OTP_TEST_MODE=true` hota hai (server test OTP wapas bhejta hai). Real SMS ke liye Render ke **Environment** tab mein ye variables add karein:

### Option A: Twilio Verify (Saudi Arabia +966 & Pakistan +92 dono ke liye best)
```
SMS_PROVIDER=twilio_verify
OTP_TEST_MODE=false
TWILIO_ACCOUNT_SID=ACxxxxxxxx
TWILIO_AUTH_TOKEN=xxxxxxxx
TWILIO_VERIFY_SERVICE_SID=VAxxxxxxxx
```

### Option B: Unifonic (Saudi Arabia +966 ke liye)
```
SMS_PROVIDER=unifonic
OTP_TEST_MODE=false
UNIFONIC_APP_SID=xxxxxxxx
UNIFONIC_SENDER_ID=Shonicl
```

### Optional: Owner/Admin Phone Numbers
```
ADMIN_PHONES=+966501234567,+923001234567
```

## 3. APK ke Sath Connect Karna
Deploy hone ke baad apna live URL link (`https://...onrender.com`) mujhe chat mein bhej dein — main usay aap ki `Shonicl-Phone-OTP.apk` mein **permanently connect** kar doon ga, taake login ke waqt kisi ko URL type bhi na karna pare!
