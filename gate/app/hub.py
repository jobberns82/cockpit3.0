"""In Cockpit: meldingen gaan via het dashboard, over de gedeelde socket."""
import http.client, json, logging, os, socket

log = logging.getLogger("gate")
SOCKETS = os.environ.get("C3_SOCKET_DIR", "")


class _Unix(http.client.HTTPConnection):
    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(self.timeout)
        self.sock.connect(os.path.join(SOCKETS, "meldingen.sock"))


class HubPush:
    """Zelfde vorm als Push; het dashboard kent de apparaten."""
    subs = ("dashboard",)
    public_key = ""

    def send(self, title, text, only=None):
        body = json.dumps({"titel": title, "tekst": text, "tag": "gate", "url": "/gate/", "urgent": True}).encode()
        conn = _Unix("hub", timeout=10)
        try:
            conn.request("POST", "/melding", body, {"Content-Type": "application/json"})
            return 1 if conn.getresponse().status == 200 else 0
        except OSError as e:
            log.warning("Melding doorgeven mislukt: %s", e)
            return 0
        finally:
            conn.close()
