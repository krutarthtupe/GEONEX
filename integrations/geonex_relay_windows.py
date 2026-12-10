#!/usr/bin/env python3
"""GeoNex Telegram relay. Run with Python 3 on the operator's own PC.
The key is generated on this PC and the token is read from its Windows clipboard. Neither is stored on disk.
No third-party packages are required; HTTPS certificates are verified.
"""
import subprocess
import os
import hashlib
import webbrowser
import json
import re
import secrets
import sys
import time
import urllib.error
import urllib.request

SITE = "https://geonex-panvel.splendidsunflower16.chatgpt.site"


class RelayError(Exception):
    def __init__(self, code, message, category="network"):
        super().__init__(message)
        self.code = code
        self.category = category


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


OPENER = urllib.request.build_opener(NoRedirect)


def request_json(url, body, headers=None, timeout=20, telegram=False):
    req = urllib.request.Request(
        url, data=json.dumps(body).encode("utf-8"), method="POST",
        headers={"Content-Type": "application/json", "Accept": "application/json",
                 **(headers or {})},
    )
    try:
        with OPENER.open(req, timeout=timeout) as response:
            return json.load(response)
    except urllib.error.HTTPError as exc:
        if telegram:
            raise RelayError(exc.code, f"Telegram returned HTTP {exc.code}.", "rejected") from None
        try:
            data = json.loads(exc.read(8192))
            detail = data.get("error", "") if isinstance(data, dict) else ""
        except (ValueError, TypeError, OSError):
            detail = ""
        raise RelayError(exc.code, detail or f"Dashboard returned HTTP {exc.code}.",
                         "rejected") from None
    except (urllib.error.URLError, OSError, TimeoutError, ValueError):
        service = "Telegram" if telegram else "dashboard"
        raise RelayError(0, f"Could not reach {service} from this PC.", "network") from None


def telegram(token, method, body=None, timeout=20):
    result = request_json(
        "https://api.telegram.org/bot" + token + "/" + method,
        body or {}, timeout=timeout, telegram=True,
    )
    if not isinstance(result, dict) or result.get("ok") is not True:
        code = result.get("error_code", 0) if isinstance(result, dict) else 0
        raise RelayError(code, "Telegram did not accept the request.", "rejected")
    return result.get("result")


def dashboard(key, method, body=None, timeout=15):
    return request_json(SITE + "/api/relay/client/" + method, body or {},
                        {"X-Relay-Key": key}, timeout=timeout)


def verify_bot(token):
    if not re.fullmatch(r"\d{5,20}:[A-Za-z0-9_-]{25,100}", token):
        raise RelayError(0, "Invalid BotFather token format.", "rejected")
    bot = telegram(token, "getMe")
    username = bot.get("username", "") if isinstance(bot, dict) else ""
    if not isinstance(bot, dict) or not bot.get("is_bot") or not re.fullmatch(r"\w{5,32}", username):
        raise RelayError(0, "Telegram did not return a valid bot.", "rejected")
    webhook = telegram(token, "getWebhookInfo")
    if isinstance(webhook, dict) and webhook.get("url"):
        raise RelayError(409, "Bot has an existing webhook. Create a dedicated bot.", "rejected")
    return username


def match_pair(updates, code):
    for update in updates:
        m = update.get("message", {})
        chat = m.get("chat", {})
        cid = chat.get("id")
        if (chat.get("type") == "private" and isinstance(cid, int) and cid > 0
                and m.get("text") == "/start " + code):
            return cid
    return None


def pair_chat(token, username, key):
    code = secrets.token_hex(16)
    print("\nOpen this one-time link in your own Telegram app and press START:")
    print(f"https://t.me/{username}?start={code}")
    print(f"If needed, send this exact command to @{username}: /start {code}")
    print("Waiting for private chat pairing (15 minutes)...", flush=True)
    deadline, offset = time.monotonic() + 900, None
    while time.monotonic() < deadline:
        dashboard(key, "heartbeat", {"botUsername": username, "paired": False})
        body = {"timeout": 10, "limit": 100, "allowed_updates": ["message"]}
        if offset is not None:
            body["offset"] = offset
        updates = telegram(token, "getUpdates", body, timeout=16)
        if not isinstance(updates, list):
            raise RelayError(0, "Telegram returned invalid pairing updates.", "rejected")
        cid = match_pair(updates, code)
        if cid is not None:
            return cid
        if updates:
            offset = max(u["update_id"] for u in updates) + 1
        elif time.monotonic() < deadline:
            time.sleep(0.4)
    raise RelayError(0, "Pairing expired; restart this relay and use its new link.", "rejected")


def deliver(token, chat_id, key, job):
    print("Sending " + ("TEST" if job.get("kind") == "test" else "live") + " alert...", flush=True)
    accepted, reason = False, "unconfirmed"
    try:
        r = telegram(token, "sendMessage", {
            "chat_id": chat_id, "text": job["body"],
            "link_preview_options": {"is_disabled": True}
        }, timeout=14)
        accepted = isinstance(r, dict) and bool(r.get("message_id"))
    except RelayError as exc:
        reason = exc.category
        print(str(exc), flush=True)
    if accepted:
        print("Telegram accepted the message. Verify it on your phone.", flush=True)
    else:
        print("Delivery was not confirmed. This alert will not be automatically resent.", flush=True)
    ack = {"id": job["id"], "lease": job["lease"], "accepted": accepted, "reason": reason}
    # Retry acknowledgment only, never sending the same Telegram message again.
    for attempt in range(3):
        try:
            dashboard(key, "ack", ack, timeout=7)
            return
        except RelayError as exc:
            if exc.code in (401, 409):
                print("Dashboard could not confirm this claim. Do not resend the alert.", flush=True)
                if exc.code == 401:
                    raise
                return
            if attempt < 2:
                time.sleep(1)
    print("Dashboard acknowledgement failed; delivery remains unconfirmed.", flush=True)


def run(token, key):
    username = verify_bot(token)
    print(f"Telegram Bot API verified: @{username}", flush=True)
    dashboard(key, "heartbeat", {"botUsername": username, "paired": False})
    chat_id = pair_chat(token, username, key)
    dashboard(key, "heartbeat", {"botUsername": username, "paired": True})
    print("\nPrivate chat paired. GEONEX RELAY ONLINE.")
    print("Open Dashboard > Alerts > PC Relay, then Send test alert.")
    print("Keep this window and the PC running for automatic notifications. Ctrl+C stops.")
    try:
        while True:
            try:
                result = dashboard(key, "claim")
                job = result.get("job") if isinstance(result, dict) else None
                if job:
                    deliver(token, chat_id, key, job)
                else:
                    time.sleep(3)
            except RelayError as exc:
                if exc.code in (401, 409):
                    raise
                print(str(exc) + " Retrying dashboard connection.", flush=True)
                time.sleep(5)
    finally:
        try:
            dashboard(key, "heartbeat", {"botUsername": username, "paired": False}, timeout=4)
        except RelayError:
            pass


def clipboard_text():
    """Read Windows clipboard locally without showing or saving its contents."""
    result = subprocess.run(
        ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
         "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Get-Clipboard -Raw"],
        capture_output=True, text=True, encoding="utf-8", errors="replace",
        timeout=10, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    if result.returncode:
        raise RuntimeError("Could not read the Windows clipboard.")
    return result.stdout.strip()


def read_credential(label, directions, pattern):
    while True:
        print("\n" + directions, flush=True)
        input("Return here and press ENTER only (do not paste): ")
        try:
            value = clipboard_text()
        except (OSError, subprocess.SubprocessError, RuntimeError):
            print("Clipboard unavailable. Copy the value again and retry, or press Ctrl+C to stop.")
            continue
        if re.fullmatch(pattern, value):
            print(label + " copied successfully. Its value is hidden.", flush=True)
            return value
        print("Clipboard does not contain a valid " + label + ". Copy the correct value and retry.")


def authorize_pc():
    key = secrets.token_hex(32)
    code = hashlib.sha256(key.encode("ascii")).hexdigest()
    link = SITE + "/?view=alerts&relay_setup=" + code
    print("\nSTEP 1: Approve this PC on the GeoNex Dashboard.", flush=True)
    print("Open the following link in the owner's browser, then click Approve this PC.")
    print(link, flush=True)
    print("The setup code can be shared with the owner; it is not the private relay key.")
    try:
        webbrowser.open(link)
    except (OSError, webbrowser.Error):
        pass
    print("Waiting up to 10 minutes for approval (Ctrl+C cancels)...", flush=True)
    deadline = time.monotonic() + 600
    while time.monotonic() < deadline:
        try:
            if dashboard(key, "verify", timeout=10).get("accepted") is True:
                print("PC approved by the dashboard. Relay key verified!", flush=True)
                return key
        except RelayError as exc:
            if exc.code not in (0, 401, 502, 503):
                raise
        time.sleep(4)
    raise RelayError(0, "PC approval timed out. Restart the relay and approve its new setup link.")


def main():
    print("=== GeoNex | Telegram PC Relay (Easy Windows Setup) ===")
    print("No relay key needs to be copied or pasted.")
    if os.name != "nt":
        print("This clipboard edition requires Windows.")
        return 1
    try:
        key = authorize_pc()
        token = read_credential(
            "BotFather token",
            "STEP 2: Copy your current BotFather API token in Telegram.",
            r"\d{5,20}:[A-Za-z0-9_-]{25,100}",
        )
    except (KeyboardInterrupt, EOFError):
        print("\nRelay stopped.")
        return 0
    except RelayError as exc:
        print("\nRelay stopped: " + str(exc))
        return 1
    try:
        run(token, key)
    except KeyboardInterrupt:
        print("\nRelay stopped.")
        return 0
    except RelayError as exc:
        print("\nRelay stopped: " + str(exc))
        print("Check the key, bot token, Telegram app, and your PC internet connection.")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
