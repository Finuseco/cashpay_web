#!/usr/bin/env python3
"""Append missing server-side Mobile Money settings without replacing existing values."""

import argparse
import getpass
import os
import re
import secrets
from urllib.parse import urlsplit

parser = argparse.ArgumentParser()
parser.add_argument("service", choices=("web", "api"))
parser.add_argument("env_file")
args = parser.parse_args()

keys = ["CASHPAY_MOBILE_MONEY_INTERNAL_TOKEN"]
if args.service == "web":
    keys += ["WONYA_API_TOKEN", "WONYA_WEBHOOK_SECRET", "INTERNAL_JOB_SECRET"]
else:
    keys += ["CASHPAY_MOBILE_MONEY_INTERNAL_URL"]

fd = os.open(args.env_file, os.O_CREAT | os.O_RDWR | os.O_APPEND, 0o600)
with os.fdopen(fd, "a+", encoding="utf-8") as env:
    import fcntl

    fcntl.flock(env, fcntl.LOCK_EX)
    env.seek(0)
    existing = env.read()
    defined = set(re.findall(r"^\s*(?:export\s+)?([A-Za-z_][A-Za-z_0-9]*)\s*=", existing, re.MULTILINE))
    additions = []
    for key in keys:
        if key in defined:
            print(f"{key} déjà défini")
            continue
        if key == "INTERNAL_JOB_SECRET":
            value = secrets.token_urlsafe(48)
        elif key.endswith("_URL"):
            value = input(f"{key} (URL du backend Web) : ").strip()
            url = urlsplit(value)
            if url.scheme not in ("http", "https") or not url.hostname or url.username or url.password or url.query or url.fragment or url.path not in ("", "/"):
                parser.error("Utilisez une URL de base HTTP(S) du backend Web.")
        else:
            value = getpass.getpass(f"{key} : ").strip()
        if not value or not re.fullmatch(r"[A-Za-z0-9_./:+\-=~\[\]]+", value):
            parser.error(f"Valeur vide ou non compatible avec un fichier d’environnement pour {key}.")
        additions.append(f"{key}={value}\n")
    if additions:
        if existing and not existing.endswith("\n"):
            env.write("\n")
        env.writelines(additions)
        env.flush()
        os.fsync(env.fileno())
        for entry in additions:
            print(f"{entry.split('=', 1)[0]} ajouté")
