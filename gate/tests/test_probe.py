import socket, unittest
from unittest import mock

from app import overview, probe

DOMAIN, NPM = "voorbeeld.nl", "192.0.2.10"


def host(name, port, enabled=True, to=NPM):
    return {"domain_names": [f"{name}.{DOMAIN}"], "enabled": enabled, "forward_host": to, "forward_port": port,
            "meta": {"nginx_online": True}}


def tunnel(**routes):
    return {"id": "t", "name": "Thuis", "status": "healthy", "connections": [],
            "ingress": [{"hostname": f"{n}.{DOMAIN}", "service": s} for n, s in routes.items()]}


class Targets(unittest.TestCase):
    def test_only_active_targets(self):
        found = overview.targets(DOMAIN, [tunnel(a=f"https://{NPM}:443", b="http://192.0.2.20:8000", c="http_status:404",
                                                 d="ssh://192.0.2.20")],
                                 [host("a", 8080), host("uit", 9000, enabled=False)], NPM)
        self.assertEqual(found, {(NPM, 8080), ("192.0.2.20", 8000), ("192.0.2.20", 22)})

    def test_warning_for_proxy_and_direct_route(self):
        _, services = overview.build(
            DOMAIN, [tunnel(a=f"https://{NPM}:443", b="http://192.0.2.20:8000")], [], [], [host("a", 8080), host("c", 81)], NPM,
            dead={(NPM, 8080): "closed", ("192.0.2.20", 8000): "silent"})
        texts = {s["label"]: " ".join(p["text"] for p in s["problems"]) for s in services}
        self.assertIn("Poort 8080 reageert niet.", texts["a"])
        self.assertIn("192.0.2.20 geeft geen antwoord.", texts["b"])
        self.assertNotIn("reageert niet", texts["c"])

    def test_disabled_proxy_gives_no_warning(self):
        _, services = overview.build(DOMAIN, [], [], [], [host("a", 8080, enabled=False)], NPM,
                                     dead={(NPM, 8080): "closed"})
        self.assertEqual(services[0]["problems"], [])


class Probe(unittest.TestCase):
    def test_open_and_closed_port(self):
        with socket.socket() as server:
            server.bind(("127.0.0.1", 0))
            server.listen()
            self.assertIsNone(probe.attempt("127.0.0.1", server.getsockname()[1]))
            port = server.getsockname()[1]
        self.assertEqual(probe.attempt("127.0.0.1", port), "closed")

    def test_doubt_stays_silent(self):
        self.assertIsNone(probe.check(("localhost", 1)))
        self.assertIsNone(probe.check(("127.0.0.1", 1)))
        with mock.patch("socket.create_connection", side_effect=socket.gaierror):
            self.assertIsNone(probe.attempt("onbekende-container", 80))
        with mock.patch("socket.create_connection", side_effect=TimeoutError):
            self.assertIsNone(probe.attempt("172.18.0.5", 80))
            self.assertIsNone(probe.attempt("een-naam", 80))
            self.assertEqual(probe.attempt("192.0.2.50", 80), "silent")

    def test_restart_is_not_reported(self):
        with mock.patch.object(probe, "attempt", side_effect=["closed", None]), mock.patch("time.sleep"):
            self.assertEqual(probe.dead([("192.0.2.10", 80)]), {})


if __name__ == "__main__":
    unittest.main()
