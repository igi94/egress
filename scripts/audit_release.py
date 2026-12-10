#!/usr/bin/env python3
"""Focused publication audit. Reports paths/commit IDs only, never matched secret values.
Run on a full clone with every branch/ref fetched. This is not a comprehensive security review.
"""
import collections
import pathlib
import re
import subprocess

PATTERNS = {
    "OpenAI-style key": rb"\bsk-(?:(?:proj|svcacct|admin)-)?[A-Za-z0-9_-]{30,}\b",
    "GitHub token": rb"\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})\b",
    "AWS access key ID": rb"\b(?:AKIA|ASIA)[A-Z0-9]{16}\b",
    "Google API key": rb"\bAIza[0-9A-Za-z_-]{35}\b",
    "private key material": rb"-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----",
    "Slack token": rb"\bxox[baprs]-[A-Za-z0-9-]{20,}\b",
}
PRIVATE_REFERENCE = re.compile(rb"https://(?:claude\.ai/code/session_[A-Za-z0-9]+|[A-Za-z0-9.-]+\.chatgpt\.site)", re.I)


def git(*args):
    return subprocess.check_output(["git", *args])


def suspicious_name(path):
    name = pathlib.PurePosixPath(path).name.lower()
    return name == "openaiapi" or name == ".env" or name.startswith(".env.") or name.endswith((".key", ".pem", ".pfx", ".p12"))


def main():
    objects = {}
    for line in git("rev-list", "--objects", "--all").decode("utf-8", errors="replace").splitlines():
        if " " in line:
            oid, path = line.split(" ", 1)
            objects[oid] = path
    entries = subprocess.run(["git", "cat-file", "--batch-check=%(objectname) %(objecttype) %(objectsize)"],
                             input=("\n".join(objects) + "\n").encode(), stdout=subprocess.PIPE, check=True).stdout
    findings = collections.Counter()
    private_refs = set()
    binary_count = text_count = large_count = 0
    for line in entries.decode().splitlines():
        oid, kind, size = line.split()
        if kind != "blob":
            continue
        path = objects[oid]
        if suspicious_name(path):
            findings[("sensitive filename", path)] += 1
        if int(size) > 20 * 1024 * 1024:
            large_count += 1
            continue
        content = git("cat-file", "blob", oid)
        if b"\0" in content[:8192]:
            binary_count += 1
            continue
        text_count += 1
        for label, pattern in PATTERNS.items():
            if re.search(pattern, content):
                findings[(label, path)] += 1
        if PRIVATE_REFERENCE.search(content):
            private_refs.add("file: " + path)
    raw = git("log", "--all", "--format=%H%x00%B%x00").split(b"\0")
    for pos in range(0, len(raw)-1, 2):
        oid, message = raw[pos].strip().decode(errors="replace"), raw[pos+1]
        if not oid:
            continue
        for label, pattern in PATTERNS.items():
            if re.search(pattern, message):
                findings[(label, "commit " + oid)] += 1
        if PRIVATE_REFERENCE.search(message):
            private_refs.add("commit: " + oid)
    print(f"Focused history scan: {text_count} text blobs; {binary_count} binary and {large_count} >20 MiB blobs excluded from content scan.")
    for (label, path), count in sorted(findings.items()):
        print(f"REVIEW: {label}: {path} ({count} matching versions)")
    print(f"Private session/QA-link references: {len(private_refs)}")
    for ref in sorted(private_refs):
        print("Review metadata before publishing:", ref)
    print("No matching token values printed. This focused scan does not establish that the repository has no secrets.")
    return 1 if findings else 0


if __name__ == "__main__":
    raise SystemExit(main())
