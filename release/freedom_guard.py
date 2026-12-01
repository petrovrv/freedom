# SPDX-License-Identifier: AGPL-3.0-or-later
"""Freedom guard: nothing personal reaches the public repository (docs/DEVELOPMENT.md).

Runs release/export_freedom.py guard on the tree being published and on every new commit (added lines, new file
names, message, author and committer). Called by the git pre-push hook (release/hooks/pre-push, enabled with
`git config core.hooksPath release/hooks`) and by devtree finish before a merge (.devtree.json "guard").

  python release/freedom_guard.py pre-push REMOTE URL < "<local ref> <local sha> <remote ref> <remote sha>" lines
  (a new branch on REMOTE: the commits its tracking refs do not have; an unnamed URL: the whole history;
  with git -c freedom.allowRewrite=true push: a force-push of a history rewrite that only deletes files passes when the old published objects are local and
  git filter-repo's commit-map (or git config freedom.rewriteMap FILE) maps every new commit to a published one)
  python release/freedom_guard.py range A..B [--rev REV]

A maintainer's clone names the private parts in its local git config (never in the tree):
  git config freedom.terms        FILE   private words; with it a missing file is an error, not a skip
  git config freedom.ownerConfig  FILE   the owner's part of the export config (private files of the owner's tree)
Exit codes: 0 clean, 2 findings (push or merge refused), 1 error.
"""
from __future__ import annotations

import pathlib
import re
import subprocess
import sys

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import export_freedom as ef  # noqa: E402

ZERO = "0" * 40
HEX_ID = re.compile(rb"\b[0-9a-f]{7,40}\b")


def git_config(repo: pathlib.Path, key: str) -> str:
    r = subprocess.run(["git", "config", "--get", key], cwd=repo, capture_output=True, text=True)
    return r.stdout.strip() if r.returncode == 0 else ""


def private_args(repo: pathlib.Path) -> list[str]:
    args = []
    terms = git_config(repo, "freedom.terms")
    if terms:
        args += ["--terms", terms, "--require-terms"]
    owner = git_config(repo, "freedom.ownerConfig")
    if owner:
        args += ["--owner-config", owner]
    return args


def run_guard(repo: pathlib.Path, rev: str, rng: str | None) -> int:
    argv = ["guard", "--repo", str(repo), "--rev", rev] + (["--range", rng] if rng else []) + private_args(repo)
    return ef.main(argv)


def _git(repo: pathlib.Path, *args: str) -> subprocess.CompletedProcess:
    return subprocess.run(["git", *args], cwd=repo, capture_output=True)


FULL_ID = re.compile(r"[0-9a-f]{40}")


def _is_commit(repo: pathlib.Path, sha: str) -> bool:
    return bool(FULL_ID.fullmatch(sha)) and _git(repo, "cat-file", "-t", sha).stdout.strip() == b"commit"


def _object_minus_links(repo: pathlib.Path, sha: str, ids: dict[str, str] | None = None) -> bytes | None:
    """A commit or tag object without its tree/parent/object lines: author, committer, tagger and message. With `ids`
    (new -> old commit) a commit id in the message that is a prefix of exactly one rewritten commit is put back to the
    same prefix of the old id (git filter-repo rewrites them) when both are real commits of this repository (a map row
    of an id that does not exist cannot turn other text into an old id); any other text must stay byte for byte."""
    r = _git(repo, "cat-file", "-p", sha)
    if r.returncode:
        return None
    head, sep, body = r.stdout.partition(b"\n\n")
    keep = [ln for ln in head.split(b"\n") if not ln.startswith((b"tree ", b"parent ", b"object "))]
    if ids:
        def back(m: re.Match) -> bytes:
            t = m.group(0).decode()
            hits = [n for n in ids if n.startswith(t)]
            if len(hits) != 1 or not all(_is_commit(repo, x) for x in (hits[0], ids[hits[0]])):
                return m.group(0)
            return ids[hits[0]][:len(t)].encode()
        body = HEX_ID.sub(back, body)
    return b"\n".join(keep) + sep + body


def _commit_of(repo: pathlib.Path, ref: str) -> str:
    """The full id of the commit a ref or a tag points to directly ('' on failure or for a tag of a tag, a tree or a
    blob: those never pass as a rewrite)."""
    t = _git(repo, "cat-file", "-t", ref)
    kind = t.stdout.decode().strip() if t.returncode == 0 else ""
    if kind == "tag":
        head = _git(repo, "cat-file", "-p", ref)
        lines = head.stdout.split(b"\n\n")[0].split(b"\n") if head.returncode == 0 else []
        if b"type commit" not in lines:
            return ""
        ref = next((ln[7:].decode() for ln in lines if ln.startswith(b"object ")), "")
    elif kind != "commit":
        return ""
    return ref if FULL_ID.fullmatch(ref) and _git(repo, "cat-file", "-t", ref).stdout.strip() == b"commit" else ""


def rewrite_allowed(repo: pathlib.Path) -> bool:
    """The rewrite exception is asked for on the command line of this one push: git -c freedom.allowRewrite=true push."""
    r = _git(repo, "config", "--show-origin", "--get", "freedom.allowRewrite")
    origin, _, value = r.stdout.decode().strip().partition("\t")
    return r.returncode == 0 and origin == "command line:" and value == "true"


def rewrite_map(repo: pathlib.Path) -> dict[str, str]:
    """new -> old commit of the last history rewrite (git filter-repo's commit-map, or git config freedom.rewriteMap)."""
    path = git_config(repo, "freedom.rewriteMap")
    if not path:
        common = _git(repo, "rev-parse", "--git-common-dir").stdout.decode().strip()
        path = str((repo / common / "filter-repo" / "commit-map").resolve())
    try:
        rows = pathlib.Path(path).read_text(encoding="ascii").split("\n")[1:]
    except OSError:
        return {}
    pairs = (r.split() for r in rows if r.strip())
    return {new: old for old, new in pairs if old != ZERO and new != ZERO}


def rewritten_only(repo: pathlib.Path, local_sha: str, remote_sha: str) -> bool:
    """True when the push replaces published history by a rewrite that only DELETES files: every commit (and the
    tag, if any) maps to a commit already reachable from the remote ref, with the same author, committer and message,
    and differs from it only by deleted paths. Such a push publishes nothing that was not public before."""
    if not FULL_ID.fullmatch(local_sha) or not FULL_ID.fullmatch(remote_sha):
        return False
    if _git(repo, "cat-file", "-e", remote_sha).returncode:
        return False  # the old published objects must be local to compare (fetch them first)
    old_tip, new_tip = _commit_of(repo, remote_sha), _commit_of(repo, local_sha)
    if not old_tip or not new_tip or _git(repo, "merge-base", "--is-ancestor", old_tip, new_tip).returncode != 1:
        return False  # a normal fast-forward (the usual range check), a tag of a tag, or git failed
    if (local_sha == new_tip) != (remote_sha == old_tip):
        return False  # a branch replaced by a tag or the other way round
    mapping = rewrite_map(repo)
    if mapping.get(new_tip) != old_tip:
        return False
    walk, pub = _git(repo, "rev-list", new_tip), _git(repo, "rev-list", old_tip)
    commits, published = walk.stdout.decode().split(), set(pub.stdout.decode().split())
    if walk.returncode or pub.returncode or not commits or not published:
        return False
    # every commit of this push maps to a published one
    pairs = {n: mapping.get(n, "") for n in commits}
    if any(o not in published for o in pairs.values()):
        return False

    def same(new: str, old: str) -> bool:
        a, b = _object_minus_links(repo, new, mapping), _object_minus_links(repo, old)
        return a is not None and b is not None and a == b

    if local_sha != new_tip and not same(local_sha, remote_sha):
        return False  # an annotated tag whose name, tagger or message changed
    for sha, old in pairs.items():
        if not same(sha, old):
            return False
        # plumbing, submodules never ignored: a changed gitlink is a change, not a deletion
        diff = _git(repo, "diff-tree", "-r", "-z", "--no-renames", "--ignore-submodules=none", "--name-status", old, sha)
        fields = diff.stdout.split(b"\0")
        if diff.returncode or any(fields[i] != b"D" for i in range(0, len(fields) - 1, 2)):
            return False
    return True


def pre_push(repo: pathlib.Path, lines: list[str], remote: str = "") -> int:
    worst = 0
    remotes = subprocess.run(["git", "remote"], cwd=repo, capture_output=True, text=True).stdout.split()
    for line in lines:
        parts = line.split()
        if len(parts) != 4:
            continue
        local_ref, local_sha, remote_ref, remote_sha = parts
        if local_sha == ZERO:  # deleting a remote branch publishes nothing
            continue
        if remote_sha == ZERO:
            # a new branch on the remote: every commit that the tracking refs of THIS remote do not have yet (other
            # remotes may be private); pushing to a URL that is no configured remote checks the whole history
            rng = f"{local_sha} --not --remotes={remote}" if remote in remotes else local_sha
        elif rewrite_allowed(repo) and rewritten_only(repo, local_sha, remote_sha):
            print(f"freedom guard: {local_ref} -> {remote_ref}: rewrite of published history that only deletes "
                  "files; nothing new is published", file=sys.stderr)
            continue
        else:
            rng = f"{remote_sha}..{local_sha}"
        print(f"freedom guard: {local_ref} -> {remote_ref}", file=sys.stderr)
        rc = run_guard(repo, local_sha, rng)
        if rc:
            print(f"freedom guard: push of {local_ref} refused (exit {rc}); see the findings above", file=sys.stderr)
        worst = max(worst, rc)
    return worst


def main(argv: list[str]) -> int:
    repo = pathlib.Path(subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True,
                                       check=True).stdout.strip())
    if argv[:1] == ["pre-push"]:
        return pre_push(repo, sys.stdin.read().splitlines(), argv[1] if len(argv) > 1 else "")
    if argv[:1] == ["range"] and len(argv) >= 2:
        rev = argv[argv.index("--rev") + 1] if "--rev" in argv else "HEAD"
        return run_guard(repo, rev, argv[1])
    print(__doc__, file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
