import { TransactionType, type PrismaClient } from "@prisma/client";
import type { PaceSources } from "@/lib/expected-pace";
import { prisma } from "@/lib/prisma";

/**
 * The bills the expected pace is drawn from, in `currency`: every enabled recurring expense, and
 * the planned expenses dated before `lt` (and on or after `gte`, when given), linked to an entry
 * yet or not — a plan's date is when it was expected, whenever it was paid.
 */
export async function loadPaceSources(
  userId: string,
  currency: string,
  dates: { gte?: Date; lt: Date },
  client: PrismaClient = prisma,
): Promise<PaceSources> {
  const [rules, plans] = await Promise.all([
    client.recurringTransaction.findMany({
      where: { userId, enabled: true, type: TransactionType.EXPENSE, account: { currency } },
      select: {
        name: true,
        amountCents: true,
        categoryId: true,
        cadence: true,
        nextExpectedDate: true,
        anchorDay: true,
        secondAnchorDay: true,
        beforeWeekend: true,
        endDate: true,
        createdAt: true,
      },
    }),
    client.plannedTransaction.findMany({
      where: { userId, type: TransactionType.EXPENSE, date: dates, account: { currency } },
      select: { date: true, name: true, amountCents: true, categoryId: true },
    }),
  ]);
  return { rules, plans };
}
