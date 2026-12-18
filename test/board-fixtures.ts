// Project boards for the page's tests, as the Projects mock drew them: web-shop with sessions on the demo
// desk, invoices-api with one, docs-site with none, and infra's board that cannot be read.
import * as fs from "node:fs";
import * as path from "node:path";
import { COLOR_FILE } from "../src/board/color.ts";
import { BOARD_IDENTITY, BOARDS_ROOT_MARK } from "../src/board/file.ts";

/** The web shop's board: this session's card, another running session's, one of a session the desk does not know (so ended, as the lock rules count it), and the rest. */
export const SHOP_BOARD = `# web-shop

## Doing
- Order summary beside the cart [lock] demo-checkout
  - [x] Summary column on desktop
  - [x] Pay button variants in Storybook
  - [ ] Checkout e2e suite green
  Keeps the pay button in view at 1280 × 720.
  [[src/checkout/OrderSummary.tsx]]
- Stripe webhooks [lock] demo-pagos
  - [ ] Idempotent retries
- Cart rebase on the new summary [lock] 0a1b2c3d

## Waiting
- Try the new checkout on staging
  waits: you decide whether it ships this week

## Todo
- Coupon field
  - [ ] Field
  - [x] Validation
- Saved cards
- <img src=x onerror="window.pwned=1"> & <b>bold</b>
  [[<script>alert(1)</script>.md]]

## Done
- Remove the old cart drawer (4f2a9c1)
  Merged after 3 review rounds.
- Price formatting per locale
`;

export const INVOICES_BOARD = `# invoices-api

## Doing
- Per-line VAT rounding [lock] demo-iva
  - [x] Rounding helper
  - [ ] Invoice totals
  - [ ] Credit notes

## Waiting
- Credit notes rounding [lock] 5e1a2b3c
  waits: your answer on the VAT question, per line or on the total; the accountant wants credit notes to follow the same rule

## Todo
- One invoice series per year
- PDF footer with the VAT breakdown

## Done
- Upgrade to Node 22 (b71e3d0)
- Migration 0041: each line stores its VAT rate
`;

/** A board no session on the desk works on, its Doing card held by a session the desk does not know. */
export const DOCS_BOARD = `# docs-site

## Doing
- Search over the guides [lock] 7f3e9a21
  - [x] Index
  - [x] Results page
  - [ ] Ranking
  - [ ] Keyboard

## Waiting
- New logo in the header
  waits: the designer's SVG files

## Todo
- Dark mode for code blocks
- Versioned docs for 2.x
- Broken links check

## Done
- Move to the new static site builder
`;

/** A column the board format does not have: the board cannot be read. */
export const INFRA_BOARD = `# infra

## Blocked
- Rotate the deploy keys
`;

/** A boards root the desk made under `root`, holding each board given by project. */
export function writeBoards(root: string, boards: Record<string, string>): void {
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(root, BOARDS_ROOT_MARK), "agent-desk boards\n", { mode: 0o600 });
  for (const [project, text] of Object.entries(boards)) {
    fs.mkdirSync(path.join(root, project), { mode: 0o700 });
    fs.writeFileSync(path.join(root, project, "board.md"), text, { mode: 0o600 });
  }
}

/**
 * Gives cards of `project`'s board under `root` the ids `ids` names by title, as the board's own writes would have
 * (each after its title, before its lock, and listed in board.json as given): ids a test draws the same on every run.
 */
export function giveIds(root: string, project: string, ids: Record<string, string>): void {
  const dir = path.join(root, project);
  const file = path.join(dir, "board.md");
  const text = fs.readFileSync(file, "utf8").replace(/^- (.+?)( \[lock\] \S+)?$/gm, (line, title: string, lock = "") => (ids[title] === undefined ? line : `- ${title} #${ids[title]}${lock}`));
  fs.writeFileSync(file, text, { mode: 0o600 });
  fs.writeFileSync(path.join(dir, BOARD_IDENTITY), `${JSON.stringify({ id: "0123456789abcdef", given: Object.values(ids) })}\n`, { mode: 0o600 });
}

/** Keeps a colour beside boards under `root`, by project, as the desk keeps one it drew: the same on every run. */
export function keepColors(root: string, colors: Record<string, string>): void {
  for (const [project, color] of Object.entries(colors)) fs.writeFileSync(path.join(root, project, COLOR_FILE), `${JSON.stringify({ color })}\n`, { mode: 0o600 });
}
