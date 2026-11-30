"""Kijkt of er nog iets luistert waar een proxy host of tunnelroute naartoe wijst.

Er wordt alleen een verbinding geopend en meteen weer gesloten; er wordt niets verstuurd.
Bij twijfel melden we niets: een vals alarm is erger dan een keer niets zeggen."""
import ipaddress, socket, time
from concurrent.futures import ThreadPoolExecutor

TIMEOUT = 2
DOCKER_RANGE = ipaddress.ip_network("172.16.0.0/12")  # vanuit deze container vaak niet te bereiken


def local_only(host):
    """localhost hoort bij de machine van NPM of de tunnel, niet bij deze container."""
    if host in ("", "localhost"):
        return True
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        return False
    return address.is_loopback or address.is_unspecified


def attempt(host, port):
    """None = in orde of niet te beoordelen, "closed" = poort dicht, "silent" = adres geeft geen antwoord."""
    try:
        socket.create_connection((host, port), timeout=TIMEOUT).close()
    except ConnectionRefusedError:
        return "closed"
    except (socket.gaierror, UnicodeError, OverflowError, ValueError):
        return None
    except OSError:
        try:
            address = ipaddress.ip_address(host)
        except ValueError:
            return None
        return None if address.version == 6 or address in DOCKER_RANGE else "silent"
    return None


def check(target):
    if local_only(target[0]):
        return None
    result = attempt(*target)
    if result:  # een herstart mag geen melding geven: nog een keer kijken
        time.sleep(1)
        result = attempt(*target)
    return result


def dead(targets):
    """{(host, poort): "closed" | "silent"} voor alles wat niet reageert."""
    targets = list(targets)
    if not targets:
        return {}
    with ThreadPoolExecutor(max_workers=16) as pool:
        return {t: result for t, result in zip(targets, pool.map(check, targets)) if result}
