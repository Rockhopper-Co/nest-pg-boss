/**
 * The pinned actionlint, zizmor and shellcheck builds the workflow-lint gate runs — ENG-10146, plan 131
 * (static quality gates) SP06. Versioned with gate.mjs (VERSION there); vendored unchanged into the seven
 * application repositories, backend's copy canonical.
 *
 * Each build is a release archive named by URL and its sha256. The archive is downloaded once into a cache
 * under the operating system's temp directory, and its sha256 is checked on EVERY run: a cached archive is
 * re-hashed, so a file changed on a shared machine is refused, not run. The cache directory is created 0700
 * and refused when another user owns it or it is not a plain directory. Only the bytes that were hashed are
 * extracted: they are written into a fresh private directory (mkdtemp, 0700) and extracted from there, so
 * nothing can swap the file between the check and the extraction. removeTools() deletes those directories
 * when the gate ends. Nothing is run from PATH: a locally installed actionlint of another version reports
 * other findings, and those would read as NEW or STALE.
 *
 * Why shellcheck is pinned too: actionlint runs whatever `shellcheck` it is given over every `run:` script,
 * and the self-hosted runner image has none (infrastructure
 * environments/ci-runners/images/rockhopper-runner-noble.pkr.hcl `base_packages`) while ubuntu-latest has
 * one. An unpinned shellcheck would make the findings depend on the runner.
 *
 * Sources, read 2026-12-02 from each release's assets through the GitHub API (`digest`); actionlint's were
 * also checked against its own actionlint_1.7.12_checksums.txt:
 * - actionlint v1.7.12 (the version adapters/actionlint.mjs was read at);
 * - zizmor v1.33.1 (the version adapters/zizmor.mjs was read at);
 * - shellcheck v0.11.0 (v0.12.0 was hours old on that date).
 * Platforms: linux-x64 (the fleet and ubuntu-latest), linux-arm64, darwin-arm64 and darwin-x64 (developer
 * machines) and win32-x64 (Windows). Any other platform fails with the platform named; it never falls back
 * to an unpinned binary. Windows builds are zip archives holding a `.exe`; tar -xf reads them, since Windows'
 * own tar (System32\tar.exe, named by path so a GNU tar earlier on PATH is not used) is bsdtar. The archive
 * layouts (binary path inside each) were listed from the downloaded, hash-checked archives on 2026-12-03.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const GH = 'https://github.com';
// [url, sha256] or [url, sha256, binary path inside the archive when it is not the tool's `bin`].
const TOOLS = {
  actionlint: {
    version: '1.7.12',
    bin: 'actionlint',
    versionArgs: ['-version'],
    builds: {
      'linux-x64': [
        `${GH}/rhysd/actionlint/releases/download/v1.7.12/actionlint_1.7.12_linux_amd64.tar.gz`,
        '8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8',
      ],
      'darwin-arm64': [
        `${GH}/rhysd/actionlint/releases/download/v1.7.12/actionlint_1.7.12_darwin_arm64.tar.gz`,
        'aba9ced2dee8d27fecca3dc7feb1a7f9a52caefa1eb46f3271ea66b6e0e6953f',
      ],
      'linux-arm64': [
        `${GH}/rhysd/actionlint/releases/download/v1.7.12/actionlint_1.7.12_linux_arm64.tar.gz`,
        '325e971b6ba9bfa504672e29be93c24981eeb1c07576d730e9f7c8805afff0c6',
      ],
      'darwin-x64': [
        `${GH}/rhysd/actionlint/releases/download/v1.7.12/actionlint_1.7.12_darwin_amd64.tar.gz`,
        '5b44c3bc2255115c9b69e30efc0fecdf498fdb63c5d58e17084fd5f16324c644',
      ],
      'win32-x64': [
        `${GH}/rhysd/actionlint/releases/download/v1.7.12/actionlint_1.7.12_windows_amd64.zip`,
        '6e7241b51e6817ea6a047693d8e6fed13b31819c9a0dd6c5a726e1592d22f6e9',
        'actionlint.exe',
      ],
    },
  },
  zizmor: {
    version: '1.33.1',
    bin: 'zizmor',
    versionArgs: ['--version'],
    builds: {
      'linux-x64': [
        `${GH}/zizmorcore/zizmor/releases/download/v1.33.1/zizmor-x86_64-unknown-linux-gnu.tar.gz`,
        '3e6a301c7a820a2501915f5a9de8c0486da82bdec7965f068477538a98743d43',
      ],
      'darwin-arm64': [
        `${GH}/zizmorcore/zizmor/releases/download/v1.33.1/zizmor-aarch64-apple-darwin.tar.gz`,
        '68516d45723aac36e9c87c47d56e8418009fcb919c6ceb44514d85b9d0c1c011',
      ],
      'linux-arm64': [
        `${GH}/zizmorcore/zizmor/releases/download/v1.33.1/zizmor-aarch64-unknown-linux-gnu.tar.gz`,
        'aa487c792a7cbbe86e4f8dccd3b66de33b3b51813c090aaa0842d7ea08a3fc35',
      ],
      'darwin-x64': [
        `${GH}/zizmorcore/zizmor/releases/download/v1.33.1/zizmor-x86_64-apple-darwin.tar.gz`,
        '8b609d38243c6dd6ddd29bf93d02d886eb507383fe4735b1cde73e66e4de4f29',
      ],
      'win32-x64': [
        `${GH}/zizmorcore/zizmor/releases/download/v1.33.1/zizmor-x86_64-pc-windows-msvc.zip`,
        'f02ebeedf651da468b4de19d31f0609050af74e11be41dc46d82e355cf44f68b',
        'zizmor.exe',
      ],
    },
  },
  shellcheck: {
    version: '0.11.0',
    bin: 'shellcheck-v0.11.0/shellcheck',
    versionArgs: ['--version'],
    builds: {
      'linux-x64': [
        `${GH}/koalaman/shellcheck/releases/download/v0.11.0/shellcheck-v0.11.0.linux.x86_64.tar.gz`,
        'b7af85e41cc99489dcc21d66c6d5f3685138f06d34651e6d34b42ec6d54fe6f6',
      ],
      'darwin-arm64': [
        `${GH}/koalaman/shellcheck/releases/download/v0.11.0/shellcheck-v0.11.0.darwin.aarch64.tar.gz`,
        '339b930feb1ea764467013cc1f72d09cd6b869ebf1013296ba9055ab2ffbd26f',
      ],
      'linux-arm64': [
        `${GH}/koalaman/shellcheck/releases/download/v0.11.0/shellcheck-v0.11.0.linux.aarch64.tar.gz`,
        '68a8133197a50beb8803f8d42f9908d1af1c5540d4bb05fdfca8c1fa47decefc',
      ],
      'darwin-x64': [
        `${GH}/koalaman/shellcheck/releases/download/v0.11.0/shellcheck-v0.11.0.darwin.x86_64.tar.gz`,
        'c2c15e08df0e8fbc374c335b230a7ee958c313fa5714817a59aa59f1aa594f51',
      ],
      'win32-x64': [
        `${GH}/koalaman/shellcheck/releases/download/v0.11.0/shellcheck-v0.11.0.zip`,
        '8a4e35ab0b331c85d73567b12f2a444df187f483e5079ceffa6bda1faa2e740e',
        'shellcheck.exe',
      ],
    },
  },
};

const TIMEOUT_MS = 10 * 60 * 1000;
const CACHE = join(tmpdir(), 'rockhopper-workflow-lint');
const TAR =
  process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
const runDirs = [];

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** The download cache: created 0700, refused when another user owns it or it is not a plain directory. */
function cacheDir() {
  mkdirSync(CACHE, { recursive: true, mode: 0o700 });
  const stat = lstatSync(CACHE);
  if (!stat.isDirectory()) throw new Error(`${CACHE} is not a plain directory; refusing it as the tool cache`);
  if (typeof process.getuid === 'function') {
    if (stat.uid !== process.getuid()) {
      throw new Error(`${CACHE} is owned by uid ${stat.uid}, not this user (uid ${process.getuid()}); refusing it as the tool cache`);
    }
    if ((stat.mode & 0o077) !== 0) chmodSync(CACHE, 0o700);
  }
  return CACHE;
}

/** The archive's verified bytes, from the cache when they still hash to the pin, else downloaded and checked. */
async function archive(name, url, want) {
  const cached = join(cacheDir(), url.split('/').pop());
  if (existsSync(cached)) {
    const bytes = readFileSync(cached);
    if (sha256(bytes) === want) return { bytes, from: 'cache' };
    console.log(`NOTE ${name}: cached ${cached} does not hash to the pin; downloading it again`);
  }
  const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`${name}: GET ${url} answered ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const got = sha256(bytes);
  if (got !== want) throw new Error(`${name}: ${url} hashes to ${got}, the pin is ${want}; refusing to run it`);
  const partial = `${cached}.${process.pid}.part`;
  writeFileSync(partial, bytes, { mode: 0o600 });
  renameSync(partial, cached);
  return { bytes, from: 'download' };
}

/** { name: absolute binary path } for every tool, each one printed as a TOOL line with what it ran. */
export async function ensureTools() {
  const platform = `${process.platform}-${process.arch}`;
  const paths = {};
  for (const [name, tool] of Object.entries(TOOLS)) {
    const build = tool.builds[platform];
    if (!build) {
      throw new Error(
        `${name} has no pinned build for ${platform} (pinned: ${Object.keys(tool.builds).join(', ')}); ` +
          'add one to tools/workflow-lint/tools.mjs with its sha256, never an unpinned binary',
      );
    }
    const [url, want, inside = tool.bin] = build;
    const { bytes, from } = await archive(name, url, want);
    // The hashed bytes themselves, written where only this process can reach them, are what tar reads.
    const dir = mkdtempSync(join(tmpdir(), `workflow-lint-${name}-`));
    runDirs.push(dir);
    const file = join(dir, url.split('/').pop());
    writeFileSync(file, bytes, { mode: 0o600, flag: 'wx' });
    const out = join(dir, 'x');
    mkdirSync(out, { mode: 0o700 });
    const flags = file.endsWith('.zip') ? '-xf' : '-xzf';
    execFileSync(TAR, [flags, file, '-C', out], { stdio: ['ignore', 'ignore', 'inherit'], timeout: TIMEOUT_MS });
    const bin = join(out, inside);
    const printed = execFileSync(bin, tool.versionArgs, { encoding: 'utf8', timeout: TIMEOUT_MS });
    if (!printed.includes(tool.version)) {
      throw new Error(`${name}: ${bin} printed ${JSON.stringify(printed.trim())}, not version ${tool.version}`);
    }
    console.log(`TOOL ${name} version=${tool.version} platform=${platform} sha256=${want} archive=${from} bin=${bin}`);
    paths[name] = bin;
  }
  return paths;
}

/** Deletes this run's extraction directories; the gate calls it when it ends, whatever the verdict. */
export function removeTools() {
  for (const dir of runDirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch (error) {
      console.log(`NOTE could not remove ${dir}: ${error.message}`);
    }
  }
}
