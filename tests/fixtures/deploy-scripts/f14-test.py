"""Offline F-14 checks against synthetic image exports."""

import hashlib
import io
import json
import runpy
import subprocess
import tarfile
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import Mock, patch

f14 = runpy.run_path(str(Path(__file__).resolve().parents[3] / 'scripts/ops/deploy/checks.py'))['f14']

OLD = 'app/node_modules/.pnpm/node_modules/pg-connection-string'
NEW = 'app/node_modules/pg-connection-string'
PACKAGE = 'pg-connection-string@2.14.1/node_modules/pg-connection-string'
OLD_TARGET = '../' + PACKAGE
NEW_TARGET = '.pnpm/' + PACKAGE
RESOLVED = '/app/node_modules/' + NEW_TARGET


def image(*entries):
    paths = {entry[0] for entry in entries}
    stream = io.BytesIO()
    with tarfile.open(fileobj=stream, mode='w') as archive:
        for path, kind, value in (
            *(entry for entry in (
                ('app/LICENSE', tarfile.REGTYPE, b'license'),
                ('app/LICENSING.md', tarfile.REGTYPE, b'licensing'),
            ) if entry[0] not in paths),
            *entries,
        ):
            member = tarfile.TarInfo(path)
            member.type = kind
            if member.isfile():
                member.size = len(value)
                archive.addfile(member, io.BytesIO(value))
            else:
                member.linkname = value
                archive.addfile(member)
    stream.seek(0)
    return stream


class F14Tests(unittest.TestCase):
    def run_f14(self, live=(), candidate=(), approvals='', *, deleted=(), tracked=None, git_symlinks=(), limit='10'):
        tracked = tracked or {}
        images = {'live': image(*live), 'candidate': image(*candidate)}

        def check_output(args):
            if args[:2] == ['docker', 'create']:
                return args[-1].encode() + b'\n'
            if args[:2] == ['git', 'diff']:
                terminator = b'\0' if '-z' in args else b'\n'
                return b''.join(path.encode() + terminator for path in deleted)
            if args[:2] == ['git', 'ls-tree']:
                if '--name-only' in args:
                    terminator = b'\0' if '-z' in args else b'\n'
                    return b''.join(path.encode() + terminator for path in tracked)
                self.assertEqual(args[-2], '--')
                path = args[-1].removeprefix(':(literal)')
                mode = b'120000' if path in git_symlinks else b'100644'
                return mode + b' blob ' + b'0' * 40 + b'\t' + path.encode() + b'\0'
            if args[:2] == ['git', 'show']:
                return tracked[args[-1].removeprefix('candidate:')]
            self.fail(f'unexpected command {args!r}')

        def export(args, *, stdout):
            self.assertEqual(args[:2], ['docker', 'export'])
            self.assertEqual(stdout, subprocess.PIPE)
            return Mock(stdout=images[args[2]], wait=Mock(return_value=0))

        commands = Mock(spec=subprocess, PIPE=subprocess.PIPE)
        commands.check_output.side_effect = check_output
        commands.Popen.side_effect = export
        stderr = io.StringIO()
        with tempfile.TemporaryDirectory() as directory, patch.dict(f14.__globals__, subprocess=commands), \
                redirect_stdout(io.StringIO()), redirect_stderr(stderr):
            approval_file = Path(directory) / 'approved.txt'
            approval_file.write_text(approvals)
            result = Path(directory) / 'f14-check.json'
            try:
                f14(directory, 'live', 'candidate', 'previous', 'candidate', limit, approval_file)
                status = 0
            except SystemExit as error:
                status = error.code
            return status, json.loads(result.read_text()) if result.exists() else None, stderr.getvalue()

    def assert_warns(self, message, **kwargs):
        status, result, stderr = self.run_f14(**kwargs)
        self.assertEqual(status, 0, stderr)
        self.assertTrue(any(message in warning for warning in result['warnings']), result['warnings'])

    def test_private_candidate_paths_stop_even_when_approved(self):
        for path, kind in (
            ('app/config/public-snapshot', tarfile.DIRTYPE),
            ('app/config/public-snapshot/source-values.json', tarfile.REGTYPE),
            ('app/.env.local', tarfile.REGTYPE),
            ('app/reports/private', tarfile.SYMTYPE),
        ):
            with self.subTest(path=path):
                data = b'private' if kind == tarfile.REGTYPE else 'target'
                status, result, stderr = self.run_f14(
                    candidate=[(path, kind, data)], approvals=path)
                self.assertEqual(status, 1)
                self.assertIn(f'private path present: {path}', result['redFlags'])
                self.assertIn(path, stderr)

    def test_credential_paths_and_link_targets_stop_deploy(self):
        paths = [
            'app/config/.env', 'app/config/.env.production/local', 'app/.pgpass',
            'app/config/tls.pem', 'app/config/tls.key', 'app/config/id_rsa.pub',
            'app/config/id_ed25519', 'app/config/identity.p12', 'app/config/identity.pfx',
            'app/config/credentials.json', 'app/config/.npmrc', 'app/config/.netrc',
            'app/config/tls.PEM', 'app/config/.ENV.production', 'app/Config/Public-Snapshot/x.json',
            'app/config/id_ecdsa', 'app/config/ID_DSA.pub', 'app/config/.git-credentials',
            'app/home/.aws/credentials', 'app/home/.docker/config.json',
        ]
        status, result, stderr = self.run_f14(candidate=[
            *((path, tarfile.REGTYPE, b'synthetic') for path in paths),
            ('app/relative-link', tarfile.SYMTYPE, '../run/secrets/.env.local'),
            ('app/archive-link', tarfile.LNKTYPE, 'run/secrets/.pgpass'),
            ('app/upper-link', tarfile.SYMTYPE, '../run/secrets/Credentials.JSON'),
        ])
        self.assertEqual(status, 1, stderr)
        self.assertCountEqual(result['redFlags'], [
            *(f'private path present: {path}' for path in paths),
            'private path present: run/secrets/.env.local',
            'private path present: run/secrets/.pgpass',
            'private path present: run/secrets/Credentials.JSON',
        ])

    def test_extra_unapproved_file_is_recorded_even_above_count_limit(self):
        path = 'app/new-runtime-file.js'
        status, result, stderr = self.run_f14(candidate=[(path, tarfile.REGTYPE, b'new')], limit='0')
        self.assertEqual(status, 0, stderr)
        self.assertEqual(result['onlyCandidateOutsideNext'], [path])
        self.assertTrue(any(path in warning for warning in result['warnings']))
        self.assertIn('file-count delta 1 exceeds the limit 0', result['warnings'])

    def test_approved_pnpm_symlink_move(self):
        package_member = (RESOLVED.lstrip('/') + '/index.js', tarfile.REGTYPE, b'package bytes')
        status, result, stderr = self.run_f14(
            live=[(OLD, tarfile.SYMTYPE, OLD_TARGET), package_member],
            candidate=[(NEW, tarfile.SYMTYPE, NEW_TARGET), package_member],
            approvals=f'{NEW}\nremoved: {OLD}\n', limit='0',
        )
        self.assertEqual(status, 0, stderr)
        self.assertEqual(result['countDelta'], 0)
        self.assertEqual(result['onlyLiveOutsideNext'], [OLD])
        self.assertEqual(result['onlyCandidateOutsideNext'], [NEW])
        self.assertEqual(result['symlinks'], {
            'live': {OLD: {'linkname': OLD_TARGET, 'resolvedTarget': RESOLVED}},
            'candidate': {NEW: {'linkname': NEW_TARGET, 'resolvedTarget': RESOLVED}},
        })
        self.assertTrue(result['approvedRemovals'][OLD]['ok'])

    def test_unapproved_symlink_warns(self):
        self.assert_warns('without an approval: ' + NEW, candidate=[(NEW, tarfile.SYMTYPE, NEW_TARGET)])
        self.assert_warns('without an approval: ' + NEW, live=[(NEW, tarfile.REGTYPE, b'bytes')],
                          candidate=[(NEW, tarfile.SYMTYPE, NEW_TARGET)])

    def test_tracked_regular_path_warns_for_symlink_even_with_a_pin(self):
        for path in ('app/tracked.js', 'app/server.js'):
            for approval in (path, f'{path} -> other'):
                with self.subTest(path=path, approval=approval):
                    self.assert_warns('tracked path requires a regular file', approvals=approval,
                                      live=[(path, tarfile.REGTYPE, b'expected')],
                                      candidate=[(path, tarfile.SYMTYPE, 'other')],
                                      tracked={path.removeprefix('app/'): b'expected'})

    def test_live_regular_or_hardlink_to_symlink_compares_pin(self):
        candidate = [(NEW, tarfile.SYMTYPE, NEW_TARGET)]
        for kind, value in ((tarfile.REGTYPE, b'bytes'), (tarfile.LNKTYPE, 'app/LICENSE')):
            with self.subTest(kind=kind):
                live = [(NEW, kind, value)]
                self.assert_warns('bare approval requires a regular file', live=live, candidate=candidate,
                                  approvals=NEW)
                status, result, stderr = self.run_f14(live=live, candidate=candidate,
                                                       approvals=f'{NEW} -> {NEW_TARGET}')
                self.assertEqual(status, 0, stderr)
                self.assertTrue(result['approved'][NEW]['ok'])

    def test_tracked_git_symlink_warns(self):
        path = 'app/tracked-link'
        tracked = {'tracked-link': b'target'}
        git_symlinks = ('tracked-link',)
        self.assert_warns('tracked path requires a regular file', approvals=f'{path} -> target',
                          candidate=[(path, tarfile.SYMTYPE, 'target')], tracked=tracked, git_symlinks=git_symlinks)
        self.assert_warns('approved file differs from its expectation', approvals=path,
                          candidate=[(path, tarfile.REGTYPE, b'target')], tracked=tracked, git_symlinks=git_symlinks)

    def test_next_root_type_change_warns(self):
        path = 'app/.next'
        live = [(path, tarfile.DIRTYPE, '')]
        for kind, value in ((tarfile.REGTYPE, b'bytes'), (tarfile.SYMTYPE, 'elsewhere')):
            with self.subTest(kind=kind):
                self.assert_warns('without an approval: ' + path, live=live, candidate=[(path, kind, value)])

    def test_symlink_to_regular_or_hardlink_warns(self):
        live = [(NEW, tarfile.SYMTYPE, NEW_TARGET)]
        data = b'bytes'
        candidate = [(NEW, tarfile.REGTYPE, data)]
        hardlink = [(NEW, tarfile.LNKTYPE, 'app/LICENSE')]
        for tree in (candidate, hardlink):
            with self.subTest(tree=tree):
                self.assert_warns('symlink replaced without approval', live=live, candidate=tree)
        for approval in (NEW, f'{NEW} {hashlib.sha256(data).hexdigest()}'):
            with self.subTest(approval=approval):
                status, result, stderr = self.run_f14(live=live, candidate=candidate, approvals=approval)
                self.assertEqual(status, 0, stderr)
                self.assertTrue(result['approved'][NEW]['ok'])
        self.assert_warns('approved file differs from its expectation', live=live, candidate=candidate,
                          approvals=f'{NEW} {"0" * 64}')
        self.assert_warns('approved file missing in candidate', live=live, candidate=hardlink, approvals=NEW)

    def test_pin_compares_raw_link_text(self):
        self.assert_warns('approved symlink target differs', candidate=[(NEW, tarfile.SYMTYPE, NEW_TARGET)],
                          approvals=f'{NEW} -> ./{NEW_TARGET}')

    def test_changed_symlink_compares_pin(self):
        live, candidate = [(NEW, tarfile.SYMTYPE, './' + NEW_TARGET)], [(NEW, tarfile.SYMTYPE, NEW_TARGET)]
        for approvals in ('', NEW):
            with self.subTest(approvals=approvals):
                self.assert_warns('changed symlink target requires a matching pin', live=live, candidate=candidate,
                                  approvals=approvals)
        status, result, stderr = self.run_f14(live=live, candidate=candidate, approvals=f'{NEW} -> {NEW_TARGET}')
        self.assertEqual(status, 0, stderr)
        self.assertEqual(result['changedSymlinksOutsideNext'], [NEW])

    def test_unapproved_removal_warns_and_git_deletion_has_no_warning(self):
        live = [(OLD, tarfile.SYMTYPE, OLD_TARGET)]
        self.assert_warns('missing in candidate (not deleted in range): ' + OLD, live=live)
        other = OLD + '.debug'
        self.assert_warns('missing in candidate (not deleted in range): ' + other,
                          live=[*live, (other, tarfile.REGTYPE, b'debug')], approvals=f'removed: {OLD}')
        status, _, stderr = self.run_f14(live=live, deleted=[OLD.removeprefix('app/')])
        self.assertEqual(status, 0, stderr)

    def test_git_names_preserve_spaces(self):
        old = [('app/old', tarfile.REGTYPE, b'bytes')]
        self.assert_warns('missing in candidate (not deleted in range): app/old', live=old, deleted=['old file'])
        status, _, stderr = self.run_f14(live=[('app/old file', tarfile.REGTYPE, b'bytes')], deleted=['old file'])
        self.assertEqual(status, 0, stderr)

        tree = [('app/old', tarfile.SYMTYPE, 'target')]
        status, _, stderr = self.run_f14(candidate=tree, approvals='app/old', tracked={'old file': b'bytes'})
        self.assertEqual(status, 0, stderr)

    def test_removed_requires_non_directory_in_live(self):
        self.assert_warns('approved removal absent from live', live=[(OLD, tarfile.DIRTYPE, '')],
                          approvals=f'removed: {OLD}')

    def test_stale_removals_warn(self):
        live = [(OLD, tarfile.SYMTYPE, OLD_TARGET)]
        for candidate in (live, [(OLD, tarfile.DIRTYPE, '')]):
            with self.subTest(candidate=candidate):
                self.assert_warns('approved removal still present in candidate', live=live, candidate=candidate,
                                  approvals=f'removed: {OLD}')
        self.assert_warns('approved removal absent from live', approvals=f'removed: {OLD}')

    def test_symlink_and_regular_file_pins_are_kind_specific(self):
        self.assert_warns('sha256 pin requires a regular file', candidate=[(NEW, tarfile.SYMTYPE, NEW_TARGET)],
                          approvals=f'{NEW} {"0" * 64}')
        self.assert_warns('symlink pin requires a symlink', candidate=[(NEW, tarfile.REGTYPE, b'bytes')],
                          approvals=f'{NEW} -> {NEW_TARGET}')

    def test_regular_file_bare_and_sha256_approvals_keep_git_byte_check(self):
        path, data = 'app/tracked', b'expected bytes'
        tree, tracked = [(path, tarfile.REGTYPE, data)], {'tracked': data}
        digest = hashlib.sha256(data).hexdigest()
        for approval in (path, f'{path} {digest}'):
            with self.subTest(approval=approval):
                status, result, stderr = self.run_f14(candidate=tree, approvals=approval, tracked=tracked)
                self.assertEqual(status, 0, stderr)
                self.assertEqual(result['approved'][path], {'sha256': digest, 'new': True, 'ok': True})
                self.assert_warns('approved file differs from its expectation', candidate=tree, approvals=approval,
                                  tracked={'tracked': b'wrong bytes'})
        self.assert_warns('approved file differs from its expectation', live=tree, candidate=tree,
                          approvals=f'{path} {"0" * 64}', tracked=tracked)

    def test_malformed_approvals_warn(self):
        for line in ('no-app/path', 'app/', 'app/../elsewhere', 'app/path bogus-sha', 'app/path ->',
                     'app/path -> target extra', 'removed:app/path', 'removed: app/path extra',
                     'removed: app/.next/old', 'app/path\nremoved: app/path'):
            with self.subTest(line=line):
                self.assert_warns('F-14 approval list:', approvals=line)

    def test_next_symlinks_and_hardlinks_are_reported(self):
        path = 'app/.next/link'
        hardlink = 'app/hardlink'
        status, result, stderr = self.run_f14(
            live=[(path, tarfile.SYMTYPE, '../old'), (hardlink, tarfile.LNKTYPE, 'app/LICENSE')],
            candidate=[(path, tarfile.SYMTYPE, '../new'), (hardlink, tarfile.LNKTYPE, 'app/LICENSING.md')],
        )
        self.assertEqual(status, 0, stderr)
        self.assertEqual(result['changedSymlinksOutsideNext'], [])
        self.assertEqual(result['symlinks']['candidate'][path]['linkname'], '../new')
        self.assertEqual(result['hardlinks']['live'], [{'path': hardlink, 'linkname': 'app/LICENSE'}])
        self.assertEqual(result['hardlinks']['candidate'], [{'path': hardlink, 'linkname': 'app/LICENSING.md'}])


if __name__ == '__main__':
    unittest.main()
