#!/usr/bin/env python3
import sys
import os

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "host"))

from helium_cookies import dump_cookies

if __name__ == "__main__":
    dump_cookies(output=sys.stdout)
