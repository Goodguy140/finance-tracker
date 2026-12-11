import type { GetPromptResult } from "@modelcontextprotocol/server";
import { z } from "zod";

/**
 * Ready-made prompts the connector offers (MCP `prompts`): in Claude they show in the "+" menu
 * under the connector's name, and start a chat with the text below. Each says which tools to use
 * and, where it could lead to a change, that nothing is changed until the person says so.
 */

export type McpPromptDefinition = {
  name: string;
  title: string;
  description: string;
  args?: z.ZodObject<Record<string, z.ZodOptional<z.ZodString>>>;
  text: (args: Record<string, string | undefined>) => string;
};

const month = z
  .string()
  .regex(/^\d{4}-\d{2}$/, "month must be YYYY-MM")
  .optional()
  .describe("YYYY-MM. This month when left out.");

const ASK_FIRST =
  "Do not change anything yet: show me what you would do and wait until I say which to go ahead with, then make each change with the write tools, one at a time.";

export const PROMPTS: readonly McpPromptDefinition[] = [
  {
    name: "monthly_check_in",
    title: "Monthly check-in",
    description: "How the month went: income against spending, budgets, unusual charges, bills coming up and what waits for review.",
    args: z.object({ month }),
    text: ({ month: ym }) =>
      [
        `Do my monthly check-in for ${ym ? `the month ${ym}` : "this month"} in my Finance Tracker.`,
        `Use get_reports with report "month"${ym ? ` and month ${ym}` : ""}, get_month_summary, get_budgets and get_upcoming_bills.`,
        "Tell me, briefly: what came in and went out compared with last month, which budgets are over or on pace to go over, any charges that look unusual, the bills and pay due in the next two weeks, and how many entries and bank rows wait for review.",
        "Where a picture says it faster, draw one chart with show_chart, such as spending against the expected pace or the budgets.",
        "Finish with at most three things worth doing, most useful first.",
        ASK_FIRST,
      ].join(" "),
  },
  {
    name: "find_subscriptions_to_cancel",
    title: "Find subscriptions I could cancel",
    description: "Recurring charges and subscriptions, what each costs a year, and which might be worth cancelling.",
    text: () =>
      [
        "Find the subscriptions and other recurring charges in my Finance Tracker that I could cancel.",
        "Use get_upcoming_bills for the recurring bills I track, get_insights_and_score for the subscriptions and price rises it noticed, and search_transactions for charges that repeat but have no recurring bill.",
        "List each with what it costs a month and a year, when it last charged, and whether the price went up. Point out ones that look forgotten, duplicated or rarely worth it.",
        "If I tell you I cancelled one, mark its recurring bill cancelled with update_recurring_rule (status cancelled).",
        ASK_FIRST,
      ].join(" "),
  },
  {
    name: "review_bank_queue",
    title: "Go through my bank queue",
    description: "Proposes how to book each bank row waiting for review, then books the ones you agree to.",
    text: () =>
      [
        "Go through the bank rows waiting for review in my Finance Tracker (get_review_queue).",
        "For each row, propose one of: add it (with its category, using list_accounts_and_categories), link it to the entry it already is (its match), pair it with the other side of a transfer (its transferPair), or ignore it, and say why in a few words. Group rows that are clearly the same kind.",
        "List the changes the bank made to entries already in my log (revisions) too, and propose taking the bank's values or keeping mine.",
        "Then wait. For the rows I agree to, use decide_bank_row, and for the changes decide_bank_change, one per call, and tell me what was done.",
        "Never decide a row or change I did not agree to.",
      ].join(" "),
  },
  {
    name: "plan_next_month",
    title: "Plan next month's budget",
    description: "Suggests next month's budgets from recent spending and the bills already due.",
    text: () =>
      [
        "Help me plan next month's budget in my Finance Tracker.",
        "Use get_budgets for this month with suggest true (its suggestions come from the last 3 and 6 full months), get_reports (overview) for the trend, and get_upcoming_bills for the bills, pay and one-off plans due next month.",
        "Suggest a monthly budget for each spending category that has one or needs one, with the reason, and show what is left after bills and budgets compared with expected income.",
        "If I agree, set the budgets with set_budget.",
        ASK_FIRST,
      ].join(" "),
  },
];

export function promptResult(definition: McpPromptDefinition, args: Record<string, string | undefined>): GetPromptResult {
  return {
    description: definition.description,
    messages: [{ role: "user", content: { type: "text", text: definition.text(args) } }],
  };
}
