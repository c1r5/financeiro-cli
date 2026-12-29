export const HELP = `financeiro — ledger on SQLite

Usage:
  financeiro [--file <path>] [--json | --json=v1] <command>
  financeiro --version | -V | version

Commands:
  account open --type checking|savings --name <name> --balance <cents> [--linked <id>] [--category reserve|goal]
  account list
  balance
  category list
  category add --name <slug> [--label <text>] [--flow expense|income|both] [--idempotency-key <key>]
  category rename --name <slug> --to <slug> [--label <text>] [--idempotency-key <key>]
  category remove --name <slug> [--idempotency-key <key>]
  post --type income|expense|transfer --amount <cents> --date YYYY-MM-DD --description <text> --account <id> [--to <id>] [--category <name>] [--create-category [--flow expense|income|both] [--label <text>]]
  list [--month <n>] [--year <n>] [--type income|expense|transfer] [--text <query>] [--since YYYY-MM-DD] [--until YYYY-MM-DD] [--limit <n>] [--with-balance] [--compact | --fields <list>]
  remove <id>
  card list [--with-usage]
  card open --name <name> --limit <cents> --closes <day> --due <day> --color <value>
  card base --card <id> --reference YYYY-MM --amount <cents>
  card purchase --card <id> --amount <cents> --date YYYY-MM-DD --description <text> --category <name>
  card installment --card <id> --amount <cents> --date YYYY-MM-DD --description <text> --category <name> --count <n> [--force]
  card invoice --card <id> --reference YYYY-MM
  card pay --card <id> --account <id> --amount <cents> --reference YYYY-MM --date YYYY-MM-DD
  card summary --card <id>
  recurring add --type income|expense --name <name> --amount <cents> --day <n> --start YYYY-MM-DD --account <id> --category <name> [--create-category [--flow expense|income|both] [--label <text>]] [--until YYYY-MM-DD] [--card <id>]
  recurring update --id <id> [--name <name>] [--amount <cents>] [--day <1-31>] [--account <id>] [--card <id>] [--category <name>] [--start YYYY-MM-DD] [--until YYYY-MM-DD] [--active true|false | --inactive]
  recurring remove --id <id>
  recurring list [--month YYYY-MM] [--with-paid-on]
  recurring pay --id <id> --month YYYY-MM [--date YYYY-MM-DD] [--amount <cents>] [--account <id>] [--card <id>]
  recurring revert --id <id> --month YYYY-MM
  forecast list [--with-paid-on]
  forecast add --type income|expense --frequency once|monthly|daily --name <name> --amount <cents> --date YYYY-MM-DD --category <name> [--create-category [--flow expense|income|both] [--label <text>]] --account <id> [--until YYYY-MM-DD] [--weekdays 0,1,2,3,4,5,6]
  forecast exclude --id <id> --date YYYY-MM-DD
  forecast pay --id <id> --date YYYY-MM-DD [--paid-on YYYY-MM-DD] [--account <id>]
  forecast edit --id <id> --date YYYY-MM-DD --amount <cents>
  forecast edit --id <id> --amount <cents> --all
  projection show [--days <n>] [--until YYYY-MM-DD] [--changes-only] [--runway]
  overview --month YYYY-MM [--with-budgets [--basis cash|cash+card]] [--with-funds] [--with-debt-plan] [--with-reserve] [--with-networth] [--with-close] [--with-runway]
  fund add --name <name> --amount <cents> --due YYYY-MM-DD --category <name> [--account <id>] [--start YYYY-MM-DD] [--idempotency-key <key>]
  fund list [--all]
  fund show [--month YYYY-MM] [--date YYYY-MM-DD] [--items]
  fund update --id <id> [--name <name>] [--amount <cents>] [--due YYYY-MM-DD] [--category <name>] [--account <id>] [--active true|false] [--idempotency-key <key>]
  fund accrue --id <id> --amount <cents> --date YYYY-MM-DD [--note <text>] [--idempotency-key <key>]
  fund spend --id <id> --amount <cents> --date YYYY-MM-DD [--account <id>] [--description <text>] [--idempotency-key <key>]
  fund remove --id <id> [--idempotency-key <key>]
  division show --month <n> --year <n> [--coverage]
  reserve show [--months <n>] [--date YYYY-MM-DD] [--essentials <list>] [--accounts <list>] [--basis cash+card|cash] [--monthly <cents>] [--target-months <n>] [--items]
  reserve target set --months <n> [--by YYYY-MM-DD] [--monthly <cents>] [--idempotency-key <key>]
  reserve target show
  reserve target remove [--idempotency-key <key>]
  networth show [--month YYYY-MM] [--date YYYY-MM-DD] [--history <n>] [--items] [--exclude-cards <list>] [--exclude-debts]
  networth snapshot [--month YYYY-MM] [--date YYYY-MM-DD] [--force] [--idempotency-key <key>]
  networth asset add --name <name> --kind cash|investment|property|vehicle|other --value <cents> [--acquired-on YYYY-MM-DD] [--note <text>] [--idempotency-key <key>]
  networth asset list [--all]
  networth asset update --id <id> [--name <name>] [--kind <kind>] [--value <cents>] [--active true|false] [--idempotency-key <key>]
  networth asset remove --id <id> [--idempotency-key <key>]
  close run --month YYYY-MM [--cycle month|salary] [--basis cash|card|all] [--date YYYY-MM-DD] [--note <text>] [--force] [--items] [--idempotency-key <key>]
  close show --month YYYY-MM [--items]
  close list [--limit <n>]
  close reopen --month YYYY-MM [--idempotency-key <key>]
  runway show [--months <n> | --days <n>] [--date YYYY-MM-DD] [--essentials <list>] [--basis cash+card|cash] [--items]
  division daily [--month YYYY-MM] [--date YYYY-MM-DD] [--income <cents>] [--general <percent>] [--salary-date YYYY-MM-DD] [--until YYYY-MM-DD | --days <n>] [--sources recurrings,transactions[,forecasts]] [--categories <list>] [--net] [--basis cash|cash+card] [--budgets] [--items]
  division weekly [--month YYYY-MM] [--date YYYY-MM-DD] [--salary-date YYYY-MM-DD] [--week-start mon|cycle] [--threshold <cents>]
  division sweep [--month YYYY-MM] [--date YYYY-MM-DD] [--salary-date YYYY-MM-DD] [--post --account <id> --to <id> [--amount <cents>]]
  debt list --month <n> --year <n> [--plan]
  debt cost --month <n> --year <n> --horizons <list>
  debt plan add --name <name> --balance <cents> --monthly-rate-bps <int> --minimum <cents> [--due-day <n>] [--recurring <id>]
  debt plan list [--all]
  debt plan update --id <id> [--balance <cents>] [--monthly-rate-bps <int>] [--minimum <cents>] [--due-day <n>] [--active true|false]
  debt plan remove --id <id>
  debt plan run --strategy avalanche|snowball [--monthly-budget <cents> | --extra <cents>] [--date YYYY-MM-DD] [--compare] [--items]
  budget set --category <name> --amount <cents>
  budget list
  budget remove --category <name>
  budget rollover set --category <name> [--mode none|surplus|full] [--cap <cents>] [--reserve-account <id>] [--start YYYY-MM] [--idempotency-key <key>]
  budget rollover list
  budget rollover remove --category <name> [--idempotency-key <key>]
  budget show [--month YYYY-MM] [--date YYYY-MM-DD] [--until YYYY-MM-DD | --days <n>] [--salary-date YYYY-MM-DD] [--basis cash|cash+card] [--items] [--with-rollover]
  budget sweep --category <name> --from <account-id> --date YYYY-MM-DD [--month YYYY-MM] [--reserve-account <id>] [--idempotency-key <key>]
  settings show
  settings set [--currency <code>] [--general <n>] [--debts <n>] [--reserve <n>] [--margin <cents>] [--installments warn|block]
  import inspect --from <path> [--entity account|card|transaction|invoice|recurring|forecast|settings] [--id <id>] [--name <text>] [--category <name>] [--type <type>] [--card <id>] [--account <id>] [--reference YYYY-MM] [--active true|false] [--month YYYY-MM]
  import plan --from <path> --entity account|card|transaction|invoice|recurring|forecast|settings [--id <id>] [--name <text>] [--category <name>] [--type <type>] [--card <id>] [--account <id>] [--reference YYYY-MM] [--active true|false] [--month YYYY-MM] [--with-deps] [--on-account <id>]
  import apply --from <path> --entity account|card|transaction|invoice|recurring|forecast|settings [--id <id>] [--name <text>] [--category <name>] [--type <type>] [--card <id>] [--account <id>] [--reference YYYY-MM] [--active true|false] [--month YYYY-MM] [--with-deps] [--on-account <id>] [--allow-dangling]
  export --to <path> [--force]
  skill list [--to <dir>]
  skill show <slug>
  skill install [<slug>...] [--to <dir>] [--force] [--dry-run]
  skill path [--to <dir>]
  simples --month YYYY-MM --revenue-month <cents> --rbt12 <cents> --payroll12 <cents> --prolabore <cents> [--fees <cents>] [--license <cents>] [--other-costs <cents>] [--activity-start YYYY-MM] [--annex auto|iii|v]

Amounts are integer cents. The file is --file, then FINANCEIRO_FILE, then ./financeiro.sqlite.
Create and update commands accept --idempotency-key. The same key and command return the first result.`;

export function usage(args: string[]): string {
	const tokens: string[] = [];
	for (let index = 0; index < args.length; index++) {
		const token = args[index];
		if (token === '--help' || token === '-h' || token === '--json' || token.startsWith('--json=')) {
			continue;
		}
		if (token === '--file') {
			index++;
			continue;
		}
		tokens.push(token);
	}
	const command = tokens[0];
	if (!command) return HELP;
	const action = tokens[1];
	const commands = HELP.split('\n').filter((line) => line.startsWith('  '));
	const matches = commands.filter((line) => {
		const text = line.trim();
		if (action && !action.startsWith('--')) return text.startsWith(`${command} ${action}`);
		return text === command || text.startsWith(`${command} `);
	});
	if (matches.length === 0) return HELP;
	return matches.join('\n');
}
