import { runDoctor, checksOk, type CheckResult } from './commands/doctor.js';
import { runSync } from './commands/sync.js';
import { runAuthTickTick } from './commands/auth-ticktick.js';
import { runCiVerdict } from './commands/ci-verdict.js';
import { runEnrich } from './commands/enrich.js';
import { getGithubToken, probeNotifications } from './github/probe.js';
import { log } from './log.js';

const NOT_YET: Record<string, string> = {
  resolve: 'Phase 5',
  pending: 'Phase 5',
};

function printChecks(checks: CheckResult[]): void {
  for (const c of checks) {
    const sym = c.status === 'pass' ? '✓' : c.status === 'warn' ? '!' : '✗';
    log.line(`${sym} ${c.name}: ${c.detail}`);
  }
}

async function main(argv: string[]): Promise<number> {
  const cmd = argv[2];
  switch (cmd) {
    case 'doctor': {
      const checks = await runDoctor({ getGithubToken, probeNotifications });
      printChecks(checks);
      return checksOk(checks) ? 0 : 1;
    }
    case 'sync': {
      return runSync({ json: argv.includes('--json') });
    }
    case 'auth': {
      if (argv[3] === 'ticktick') return runAuthTickTick();
      log.error('usage: ghtt auth ticktick');
      return 2;
    }
    case 'ci-verdict': {
      return runCiVerdict(argv);
    }
    case 'enrich': {
      return runEnrich(argv);
    }
    case 'resolve':
    case 'pending': {
      log.error(`\`ghtt ${cmd}\` not implemented yet (${NOT_YET[cmd]}).`);
      return 2;
    }
    case undefined:
    case '-h':
    case '--help': {
      log.line(
        'ghtt — GitHub-triage → TickTick.\n' +
          'Commands: doctor | sync | enrich | resolve | ci-verdict | auth | pending',
      );
      return 0;
    }
    default: {
      log.error(`unknown command: ${cmd}`);
      return 2;
    }
  }
}

main(process.argv)
  .then((code) => process.exit(code))
  .catch((err: unknown) => {
    log.error(err instanceof Error ? (err.stack ?? err.message) : String(err));
    process.exit(1);
  });
