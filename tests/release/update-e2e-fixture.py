#!/usr/bin/env python3
"""Refresh test bundle text while retaining its 19-migration image/schema facts."""
import hashlib
import json
import os
import pathlib
import re
import shlex
import shutil
import sys


def regular(file):
    if file.is_symlink() or not file.is_file():
        raise ValueError(f'Expected regular fixture input: {file.name}')
    return file


def digest(file):
    with regular(file).open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def refresh(source, dest, root, evidence, updater_head):
    if source.resolve() == dest.resolve() or root.resolve() == dest.resolve():
        raise ValueError('Fixture destination must be separate from source and repository.')
    if not re.fullmatch(r'[a-f0-9]{40}', updater_head):
        raise ValueError('Expected a recorded updater revision.')
    original = regular(source / 'manifest.json').read_bytes()
    manifest = json.loads(original)
    if (manifest['releaseStatus'] != 'NOT A RELEASE' or manifest['migrationCount'] != 19
            or len(manifest['migrations']) != 19):
        raise ValueError('Expected the retained NOT A RELEASE 19-migration fixture.')

    updater = regular(root / 'scripts/release/update.sh')
    declarations = re.findall(r'^allowed=\(([^\n]*)\)$', updater.read_text(), re.MULTILINE)
    if len(declarations) != 1:
        raise ValueError('Cannot identify the updater fixed allowlist.')
    files = shlex.split(declarations[0])
    if (not files or files != sorted(set(files)) or 'SHA256SUMS' in files
            or any(not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]*', name) for name in files)):
        raise ValueError('Invalid updater fixed allowlist.')
    retained = {'images.tar', 'compose.yaml', 'manifest.json'}
    if not retained.issubset(files):
        raise ValueError('Updater allowlist lacks retained bundle facts.')
    inputs = {}
    origins = {}
    for name in files:
        if name == 'manifest.json':
            origins[name] = 'generated from retained manifest'
        elif name in retained:
            inputs[name] = regular(source / name)
            origins[name] = f'retained fixture/{name}'
        else:
            candidate = root / 'scripts/release' / name
            if not candidate.exists():
                candidate = root / name
            inputs[name] = regular(candidate)
            origins[name] = str(candidate.relative_to(root))
    # Resolve every required input before changing a prepared destination.
    for directory in [dest, evidence]:
        if directory.is_symlink():
            raise ValueError('Fixture/evidence directories must not be symlinks.')
        directory.mkdir(mode=0o700, exist_ok=True)
        directory.chmod(0o700)
    for entry in dest.iterdir():
        if entry.name not in {*files, 'SHA256SUMS'}:
            regular(entry).unlink()
        else:
            regular(entry)
    refreshed = {}
    for name, input_file in inputs.items():
        shutil.copyfile(input_file, dest / name)
        (dest / name).chmod(0o600)
        if name not in retained:
            refreshed[name] = digest(dest / name)
    manifest['files'] = files
    (dest / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')
    (dest / 'manifest.json').chmod(0o600)
    checksums = {name: digest(dest / name) for name in files}
    (dest / 'SHA256SUMS').write_text(''.join(f'{sha}  {name}\n' for name, sha in checksums.items()))
    (dest / 'SHA256SUMS').chmod(0o600)
    provenance = dict(fixtureDirectory=str(source), imageRevision=manifest['revision'],
                      migrationCount=manifest['migrationCount'], images=manifest['images'],
                      originalManifestSha256=hashlib.sha256(original).hexdigest(),
                      updaterHead=updater_head, refreshedFiles=refreshed,
                      allowlistSource='scripts/release/update.sh', allowlistSha256=digest(updater),
                      files={name: dict(source=origins[name], sha256=sha) for name, sha in checksums.items()},
                      manifestSha256=checksums['manifest.json'],
                      sha256sumsSha256=digest(dest / 'SHA256SUMS'))
    (evidence / 'nomig-provenance.json').write_text(json.dumps(provenance, indent=2) + '\n')
    (evidence / 'nomig-provenance.json').chmod(0o600)


if __name__ == '__main__':
    try:
        if len(sys.argv) != 6:
            raise ValueError('Usage: update-e2e-fixture.py <source> <destination> <repo> <evidence> <updater-head>')
        os.umask(0o077)
        refresh(*(pathlib.Path(arg) for arg in sys.argv[1:5]), sys.argv[5])
    except (ValueError, OSError, KeyError, TypeError) as error:
        print(f'Fixture refresh failed: {error}', file=sys.stderr)
        sys.exit(1)
