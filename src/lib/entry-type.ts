import { CategoryKind, TransactionType, type Prisma } from "@prisma/client";
import { ensureFallbackCategoryFor } from "@/lib/fallback-categories";
import { MAX_AMOUNT_CENTS } from "@/lib/money";
import { markAsTransfer, setTransferAccount, TRANSFER_MARK_REFUSALS, unmarkTransfer } from "@/lib/transfer-marking";
import { convertAmountCents } from "@/lib/transfer-type";

/**
 * Changing what an entry counts as: an expense, income or a transfer. The website does
 * expense or income → transfer and back with the log's Mark as transfer and Not a transfer
 * (`transfer-marking.ts`), and this runs those same steps. It also switches an expense and an
 * income directly, which the website leaves to delete and re-add.
 *
 * The money keeps the way it moved unless a new amount is given: income of $50 becomes a $50
 * refund (an expense of -$50), and a refund becomes $50 of income. An expense of money going out
 * has no income it could be, so that switch needs the amount the person says came in.
 *
 * A category of the new kind can be named; otherwise the entry lands in the catch-all ("Other",
 * "Other Income"), as Not a transfer does. A transfer can be given the account on its other side.
 * Everything runs in the caller's transaction and throws `EntryTypeError` to refuse, so a
 * refusal halfway (a transfer unmarked, then found to need an amount) leaves nothing changed.
 */

type Tx = Prisma.TransactionClient;

export type EntryKind = "EXPENSE" | "INCOME" | "TRANSFER";

export class EntryTypeError extends Error {
  constructor(message: string, readonly notFound = false) {
    super(message);
    this.name = "EntryTypeError";
  }
}

const NAMES: Record<EntryKind, string> = { EXPENSE: "an expense", INCOME: "income", TRANSFER: "a transfer" };

export async function changeEntryType(
  tx: Tx,
  input: {
    userId: string;
    transactionId: string;
    to: EntryKind;
    categoryId?: string;
    transferAccountId?: string | null;
    amountCents?: number;
  },
): Promise<void> {
  const { userId, transactionId, to } = input;
  const existing = await tx.transaction.findFirst({
    where: { id: transactionId, userId },
    select: { type: true, creditCents: true, _count: { select: { splitParts: true, owedShares: true } } },
  });
  if (!existing) throw new EntryTypeError("No entry with that id.", true);
  if (existing.type === to) throw new EntryTypeError(`It is already ${NAMES[to]}.`);

  if (to === TransactionType.TRANSFER) {
    if (input.categoryId !== undefined) throw new EntryTypeError("A transfer stays in the transfer category.");
    if (input.amountCents !== undefined) throw new EntryTypeError("Make it a transfer first, then change its amount.");
    const marked = await markAsTransfer(tx, { userId, transactionId });
    if (!marked.ok) throw new EntryTypeError(TRANSFER_MARK_REFUSALS[marked.reason]);
    if (input.transferAccountId) {
      const set = await setTransferAccount(tx, { userId, transactionId, transferAccountId: input.transferAccountId });
      if (!set.ok) throw new EntryTypeError(set.reason === "not-found" ? "No account with that id." : TRANSFER_MARK_REFUSALS[set.reason]);
    }
    return;
  }

  if (input.transferAccountId !== undefined) throw new EntryTypeError("Only a transfer has an account on its other side.");
  let from: EntryKind = existing.type;
  if (from === TransactionType.TRANSFER) {
    // Not a transfer: each leg of a pair counts again, by the way its money moved.
    const unmarked = await unmarkTransfer(tx, { userId, transactionId });
    if (!unmarked.ok) throw new EntryTypeError(TRANSFER_MARK_REFUSALS[unmarked.reason]);
    from = unmarked.type as EntryKind;
  }

  const current = await tx.transaction.findUniqueOrThrow({ where: { id: transactionId }, select: { amountCents: true } });
  let amountCents = current.amountCents;
  if (from !== to) {
    if (existing._count.splitParts > 0) throw new EntryTypeError(`A split expense cannot be ${NAMES[to]}. Remove the split first.`);
    if (existing._count.owedShares > 0) throw new EntryTypeError("Someone owes you part of this expense. Remove what they owe first.");
    if (existing.creditCents) throw new EntryTypeError("This expense has credits taken off it. Change it on the website.");
    amountCents = convertAmountCents(from, amountCents, to);
  }
  if (input.amountCents !== undefined) amountCents = input.amountCents;
  if (amountCents === 0 || Math.abs(amountCents) > MAX_AMOUNT_CENTS) throw new EntryTypeError("The amount is out of range.");
  if (to === TransactionType.INCOME && amountCents < 0) {
    throw new EntryTypeError(
      input.amountCents === undefined
        ? "This was money going out, so as income it needs the amount that came in: send amountCents."
        : "Income must be positive.",
    );
  }

  const kind = to === TransactionType.INCOME ? CategoryKind.INCOME : CategoryKind.EXPENSE;
  let categoryId: string | undefined;
  if (input.categoryId !== undefined) {
    const owned = await tx.category.count({ where: { id: input.categoryId, userId, kind } });
    if (!owned) throw new EntryTypeError(`No ${kind.toLowerCase()} category with that id.`, true);
    categoryId = input.categoryId;
  } else if (from !== to) {
    categoryId = await ensureFallbackCategoryFor(tx, userId, kind);
  }

  await tx.transaction.update({
    where: { id: transactionId },
    data: { type: to, amountCents, ...(categoryId ? { categoryId } : {}) },
  });
}
