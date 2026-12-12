"""
alert_service.py  —  VaakSetu caregiver alerts (owner: Rithvik)

When an urgent phrase is confirmed, or the SOS button is pressed:
  1. The alert is logged in the `alerts` collection.
  2. Each caregiver gets a Firebase Cloud Messaging push (if they have an fcm_token
     and Firebase is connected) and a Twilio SMS (if Twilio keys are set).
  3. If neither channel is available, a clear console alert is printed so the
     demo still shows what would have happened.

acknowledge_alert(alert_id) marks the alert as "acknowledged" ("I'm coming").
"""

import os
from datetime import datetime
from typing import Dict, List, Optional

from app.services import firebase_service as fb


def _twilio_configured() -> bool:
    return all(os.getenv(k, "").strip() for k in
               ("TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_PHONE_NUMBER"))


def build_message(user_name: str, phrase_text: str) -> str:
    """Format: "[Name] said: [Phrase] — [Time]"."""
    time_str = datetime.now().strftime("%I:%M %p").lstrip("0")
    return f"{user_name} said: {phrase_text} — {time_str}"


def _send_fcm(token: str, title: str, body: str, alert_id: str, user_id: str) -> bool:
    if not fb.is_firebase():
        return False
    try:
        from firebase_admin import messaging
        msg = messaging.Message(
            notification=messaging.Notification(title=title, body=body),
            data={"alert_id": alert_id, "user_id": user_id, "type": "vaaksetu_alert"},
            token=token,
        )
        messaging.send(msg)
        return True
    except Exception as e:
        print(f"[alert_service] FCM push failed: {e}")
        return False


def _send_sms(phone: str, body: str) -> bool:
    if not (_twilio_configured() and phone):
        return False
    try:
        from twilio.rest import Client
        client = Client(os.getenv("TWILIO_ACCOUNT_SID"), os.getenv("TWILIO_AUTH_TOKEN"))
        client.messages.create(body=body, from_=os.getenv("TWILIO_PHONE_NUMBER"), to=phone)
        return True
    except Exception as e:
        print(f"[alert_service] Twilio SMS to {phone} failed: {e}")
        return False


def _console_alert(caregiver_name: str, phone: str, body: str) -> None:
    line = "=" * 60
    print(f"\n{line}\n  🚨 CAREGIVER ALERT (demo mode – no push/SMS configured)\n"
          f"  To   : {caregiver_name} {('(' + phone + ')') if phone else ''}\n"
          f"  Msg  : {body}\n{line}\n")


def send_caregiver_alert(user_id: str, phrase_text: str, is_sos: bool = False) -> Dict:
    """Log the alert and notify every caregiver. Returns a summary for the frontend."""
    user = fb.get_user(user_id) or {}
    user_name = user.get("name") or "Your family member"
    caregivers = fb.get_caregivers(user_id)

    shown_text = f"🆘 SOS — {phrase_text}" if is_sos else phrase_text
    body = build_message(user_name, shown_text)
    title = "VaakSetu SOS" if is_sos else "VaakSetu urgent message"

    # Log first so we have an alert_id to put in the push payload.
    sent_to_names = [cg.get("name", "Caregiver") for cg in caregivers]
    alert = fb.create_alert(user_id, shown_text, sent_to=sent_to_names, status="sent")

    deliveries: List[Dict] = []
    for cg in caregivers:
        name, phone, token = cg.get("name", "Caregiver"), cg.get("phone", ""), cg.get("fcm_token")
        push_ok = _send_fcm(token, title, body, alert["id"], user_id) if token else False
        sms_ok = _send_sms(phone, body)
        if not push_ok and not sms_ok:
            _console_alert(name, phone, body)
        deliveries.append({
            "caregiver_id": cg.get("id"),
            "name": name,
            "push": push_ok,
            "sms": sms_ok,
            "console": not push_ok and not sms_ok,
        })

    if not caregivers:
        _console_alert("(no caregivers saved yet)", "", body)

    return {
        "alert_id": alert["id"],
        "status": alert["status"],
        "message": body,
        "sent_to": sent_to_names,
        "deliveries": deliveries,
        "created_at": alert["created_at"],
    }


def acknowledge_alert(alert_id: str) -> Optional[Dict]:
    """Caregiver tapped "I'm coming"."""
    alert = fb.update_alert_status(alert_id, "acknowledged")
    if alert:
        print(f"[alert_service] ✅ Alert {alert_id} acknowledged — caregiver is coming.")
    return alert
