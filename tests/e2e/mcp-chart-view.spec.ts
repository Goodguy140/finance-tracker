import { expect, test, type Page } from "@playwright/test";
import { CHART_VIEW_HTML } from "../../src/lib/mcp/chart-view";
import type { ChartSpec } from "../../src/lib/mcp/charts";

/**
 * `show_chart`'s view in a browser, with this page playing the MCP Apps host as Claude does: a
 * sandboxed frame that asks `ui/initialize`, is sent the tool result, and asks to be resized.
 * The server's half (which numbers go in) is covered by the unit tests; this is the drawing.
 */

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const incomeVsSpending: ChartSpec = {
  chart: "income_vs_spending",
  title: "Income and spending",
  subtitle: "Last 12 months",
  currency: "CAD",
  headline: { label: "Left over", cents: 1_234_500, detail: null },
  note: null,
  plot: {
    form: "columns",
    labels: MONTHS,
    fullLabels: MONTHS.map((m) => `${m} 2026`),
    series: [
      { name: "Income", values: MONTHS.map((_, i) => 520_000 + i * 100) },
      { name: "Spending", values: MONTHS.map((_, i) => (i === 3 ? 0 : 380_000 + i * 100)) },
    ],
  },
};

const byCategory: ChartSpec = {
  chart: "spending_by_category",
  title: "Spending by category",
  subtitle: "December 2026",
  currency: "CAD",
  headline: { label: "Spent", cents: 1525, detail: null },
  note: null,
  plot: { form: "bars", rows: [{ label: '<img src=x onerror="window.parent.hacked=1">Coffee', cents: 1525 }] },
};

/** Mounts the view and answers it as a host; returns what it asked for. */
async function mountView(page: Page, result: unknown) {
  await page.setContent('<!DOCTYPE html><html><body style="margin:0"></body></html>');
  await page.evaluate(
    ([html, toolResult]) => {
      const frame = document.createElement("iframe");
      frame.setAttribute("sandbox", "allow-scripts");
      frame.style.cssText = "width:600px;height:50px;border:0";
      frame.srcdoc = html as string;
      const seen: { initialize: number; heights: number[] } = { initialize: 0, heights: [] };
      (window as unknown as { seen: typeof seen }).seen = seen;
      window.addEventListener("message", (event) => {
        if (event.source !== frame.contentWindow) return;
        const m = event.data;
        const reply = (message: unknown) => frame.contentWindow!.postMessage(message, "*");
        if (m.method === "ui/initialize") {
          seen.initialize += 1;
          reply({
            jsonrpc: "2.0",
            id: m.id,
            result: { protocolVersion: "2026-01-26", hostInfo: { name: "e2e", version: "1" }, hostCapabilities: {}, hostContext: { theme: "dark" } },
          });
        } else if (m.method === "ui/notifications/initialized") {
          reply({ jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { arguments: {} } });
          reply({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: toolResult });
        } else if (m.method === "ui/notifications/size-changed") {
          seen.heights.push(m.params.height);
          frame.style.height = `${m.params.height}px`;
        }
      });
      document.body.appendChild(frame);
    },
    [CHART_VIEW_HTML, result] as const,
  );
  return page.frameLocator("iframe");
}

test("the chart view draws a tool result in the chat, reads out each month, and shows it as a table", async ({ page }) => {
  const view = await mountView(page, { content: [{ type: "text", text: "{}" }], structuredContent: incomeVsSpending });

  await expect(view.locator(".hero-value")).toHaveText("$12,345.00");
  await expect(view.locator(".legend li")).toHaveText(["Income", "Spending"]);
  // One column per month and series, except the empty one.
  await expect(view.locator("path.s1")).toHaveCount(12);
  await expect(view.locator("path.s2")).toHaveCount(11);
  // The frame asked to be as tall as the chart.
  await expect.poll(() => page.evaluate(() => Math.max(0, ...(window as unknown as { seen: { heights: number[] } }).seen.heights))).toBeGreaterThan(250);
  expect(await page.evaluate(() => (window as unknown as { seen: { initialize: number } }).seen.initialize)).toBe(1);

  // The arrow keys read each month out, every series at once.
  await view.locator("svg").focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  const tip = view.locator(".tooltip");
  await expect(tip.locator(".tooltip-title")).toHaveText("Feb 2026");
  await expect(tip.locator(".tooltip-row")).toHaveText(["$5,201.00Income", "$3,801.00Spending"]);

  await view.getByRole("button", { name: "Table" }).click();
  await expect(view.locator("tbody tr")).toHaveCount(12);
  await expect(view.locator("tbody tr").nth(3).locator("td")).toHaveText(["Apr 2026", "$5,203.00", "$0.00"]);

  // A name is shown as text, never run as markup.
  const bars = await mountView(page, { content: [{ type: "text", text: "{}" }], structuredContent: byCategory });
  await expect(bars.locator(".row-label")).toHaveText('<img src=x onerror="window.parent.hacked=1">Coffee');
  await expect(bars.locator("img")).toHaveCount(0);

  // A refusal is shown as the server worded it.
  const refused = await mountView(page, { isError: true, content: [{ type: "text", text: "Nothing to chart: no budgets are set for that period." }] });
  await expect(refused.locator(".message")).toHaveText("Nothing to chart: no budgets are set for that period.");
});
