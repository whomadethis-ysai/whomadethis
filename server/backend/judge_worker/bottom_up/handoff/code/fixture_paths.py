"""Select a private test example by characteristics, never by a distributed identifier."""


def largest_packet(baseline):
    return max((baseline / "packets").glob("*.json"),
               key=lambda path: (path.stat().st_size, path.name))
