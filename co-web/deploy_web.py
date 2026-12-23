# SPDX-License-Identifier: AGPL-3.0-or-later
# Uploads dist/ to the web root of the CO site (install.json site.webRoot) (keeps auth/ and default.php) through the SSH connection of install.json (or hz.py).
import io, os, sys, tarfile
from precompress import precompress

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "install"))
import aiwb_install  # noqa: E402  Freedom F1: site and server paths of this install
# Freedom F2: the SSH connection of install.json site.ssh; the owner's hz.py (~/.ssh) stays first where it exists
sys.path.insert(0, os.path.join(os.path.expanduser("~"), ".ssh"))
try:
    import hz
    _connect = hz.connect
except ImportError:
    _connect = aiwb_install.ssh_connect
WEB = aiwb_install.get("site.webRoot", "").rstrip("/")
HOME = aiwb_install.get("site.home", "").rstrip("/")
if not WEB or not HOME:
    sys.exit("install.json: site.webRoot and site.home are required")
print("Precompressed %d interface files" % precompress(os.path.join(HERE, "dist")))
buf = io.BytesIO()
with tarfile.open(fileobj=buf, mode="w:gz") as tar:
    tar.add(os.path.join(HERE, "dist"), arcname=".")
buf.seek(0)
c = _connect()
sftp = c.open_sftp()
sftp.putfo(buf, HOME + "/co-dist.tgz")
# vNEXT: assets of earlier builds stay for 14 days: a page or service worker that still runs the old build loads its lazy chunks from them
# precompressed root files (index.html.br …) of the previous build go first; tar brings the new ones
_, out, err = c.exec_command("set -e; cd %s; rm -f -- *.br *.gz; tar xzf ~/co-dist.tgz -C %s; rm ~/co-dist.tgz; ls -la %s %s/assets" % (WEB, WEB, WEB, WEB))
print(out.read().decode(), err.read().decode())
current = set()
for root, _dirs, files in os.walk(os.path.join(HERE, "dist", "assets")):
    for f in files:
        current.add(os.path.relpath(os.path.join(root, f), os.path.join(HERE, "dist", "assets")).replace(os.sep, "/"))
_, out, err = c.exec_command("cd %s/assets && find . -type f -mtime +14" % WEB)
for line in out.read().decode().splitlines():
    rel = line[2:] if line.startswith("./") else line
    if rel and rel not in current:
        sftp.remove("%s/assets/%s" % (WEB, rel))
        print("pruned old asset", rel)
sftp.close()
c.close()
