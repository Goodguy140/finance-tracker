/** What the server's `/api/v1` routes answer, as far as the app reads them. Fields are only ever added. */

export type Me = {
  user: { id: string; email: string; displayName: string; timezone: string; countryCode: string; currency: string };
  device: { id: string };
  /** What the server takes beyond the first API (`rules`: `/api/v1/rules`). Absent from older servers. */
  features?: string[];
};

export type BudgetRow = {
  categoryId: string;
  categoryName: string;
  /** The month's limit, rollover included. */
  limitCents: number;
  monthlyLimitCents: number;
  /** Carried in by rollover: positive left over from earlier months, negative overspent. */
  rolloverCents: number;
  spentCents: number;
  percentUsed: number;
  /** Added in Phase 3; absent from older servers. */
  groupName?: string | null;
  rollover?: boolean;
};

export type YearlyBudgetRow = {
  categoryId: string;
  categoryName: string;
  groupName: string | null;
  limitCents: number;
  monthlyCents: number;
  setAsideCents: number;
  spentCents: number;
  /** Set aside less spent: positive is waiting in the fund, negative is spent ahead of it. */
  fundCents: number;
  leftForYearCents: number;
};

/** A month, year to date or custom range as the server shows it (`from`/`to` both included). */
export type AppPeriod = { range: 'month' | 'ytd' | 'custom'; from: string; to: string; label: string };

export type Budgets = {
  periodMonth: string;
  /** The month, year to date or custom range shown; absent from older servers, which show only months. */
  period?: AppPeriod;
  /** The person's own this month, which budgets are changed from. Absent from servers that take no changes. */
  currentMonth?: string;
  /** Each budget's category has a page (`GET /api/v1/categories/:id/trend`). Absent from older servers. */
  trends?: boolean;
  currency: string;
  budgets: BudgetRow[];
  totalLimitCents: number;
  totalSpentCents: number;
  yearly?: YearlyBudgetRow[];
};

export type SafeToSpend = {
  safeCents: number;
  perDayCents: number;
  daysLeft: number;
  incomeReceivedCents: number;
  spentCents: number;
  expectedIncomeCents: number;
  billsDueCents: number;
  budgetLeftCents: number;
  goalsCents: number;
  /** The bill buffer in days, null when off. These three are absent from older servers. */
  bufferDays?: number | null;
  /** The last day of next month's bills the buffer holds back; null when it is off or ends this month. */
  bufferUntilYmd?: string | null;
  /** Next month's bills due through `bufferUntilYmd`, already taken off `safeCents`. */
  bufferBillsCents?: number;
};

/** `GET`/`PATCH /api/v1/safe-to-spend`: the bill buffer, with Safe to spend as it now stands. */
export type SafeToSpendSettings = {
  bufferDays: number | null;
  maxBufferDays: number;
  currency: string;
  safeToSpend: SafeToSpend;
  /** Whether Home shows zero-based budgeting's "To assign"; absent from older servers. */
  zeroBased?: boolean;
};

/** Zero-based budgeting for the month: income less every dollar already given a job. */
export type ZeroBased = {
  toAssignCents: number;
  incomeCents: number;
  assignedCents: number;
  billsOutsideBudgetsCents: number;
  spentOutsideBudgetsCents: number;
  goalsCents: number;
  overspent: { categoryId: string; categoryName: string; overCents: number }[];
  overspentCents: number;
};

export type UpcomingItem = {
  date: string;
  name: string;
  type: 'expense' | 'income';
  amountCents: number;
  overdue: boolean;
  planned: boolean;
};

export type Summary = {
  month: string;
  today: string;
  currency: string;
  safeToSpend: SafeToSpend;
  /** Set when zero-based budgeting is on; null when off, absent from older servers. */
  zeroBased?: ZeroBased | null;
  budgets: {
    count: number;
    totalLimitCents: number;
    totalSpentCents: number;
    watch: { categoryId: string; categoryName: string; limitCents: number; spentCents: number; percentUsed: number }[];
  };
  upcoming: { days: number; items: UpcomingItem[]; billsCents: number; incomeCents: number };
  waiting: { bankQueue: number; needsReview: number };
};

export type TransactionType = 'expense' | 'income' | 'transfer';

/** One entry as `GET /api/v1/transactions` lists it. Amounts are in the entry's own sign convention. */
export type Transaction = {
  id: string;
  type: TransactionType;
  date: string;
  postedDate: string | null;
  title: string | null;
  amountCents: number;
  currency: string | null;
  categoryId: string;
  categoryName: string;
  accountId: string | null;
  accountName: string | null;
  transferAccountId: string | null;
  note: string | null;
  tags: string[];
  splits: { categoryId: string; amountCents: number }[];
  owedToYouCents: number;
  verified: boolean;
  /** Added in Phase 3; absent from older servers. */
  transferAccountName?: string | null;
  needsReview?: boolean;
  creditCents?: number | null;
  attachmentCount?: number;
  /**
   * The other leg of a paired transfer. Sent by servers that let the phone change a transfer's
   * accounts; absent from older ones, which refuse it.
   */
  transferPeerId?: string | null;
};

/** A receipt kept with an entry, as `GET /api/v1/transactions/:id` lists it. */
export type Attachment = { id: string; fileName: string; contentType: string; sizeBytes: number };

/** One entry as `GET /api/v1/transactions/:id` answers: the list's fields and its receipts. */
/** Someone who owes part of an expense back. */
export type OwedShare = { id: string; name: string; amountCents: number; paidAt: string | null };

export type TransactionDetail = Transaction & {
  attachments?: Attachment[];
  /**
   * Who owes part of it back. Sent by servers that let the phone change splits and shares; an
   * older one leaves it out and refuses both.
   */
  owedShares?: OwedShare[];
};

/** `GET /api/v1/owed`: what people owe back, outstanding first in importance, newest expense first. */
export type OwedToYou = {
  currency: string;
  outstandingCents: number;
  items: {
    id: string;
    name: string;
    amountCents: number;
    currency: string;
    transactionId: string;
    expenseLabel: string;
    expenseDate: string;
    paidAt: string | null;
  }[];
};

export type TransactionPage = {
  transactions: Transaction[];
  nextCursor: string | null;
  /** The server takes `POST /api/v1/transactions/bulk`. Added after build 17. */
  bulkEdit?: boolean;
};

export type Category = { id: string; name: string; kind: 'expense' | 'income' | 'transfer' };
export type Account = { id: string; name: string; type: string; currency: string; archived: boolean };
export type Tag = { id: string; name: string; count: number };

/** What `GET /api/v1/quick-add` reads typed text as: the entry, and how saving it would book it. */
export type QuickAddPreview = {
  amountCents: number;
  title: string;
  dateYmd: string;
  categoryName: string;
  accountName: string | null;
  /** A rule's split, described, when the expense would be split. */
  split: string | null;
  /** Set when a "Mark as transfer" rule matches, so saving books a transfer. */
  transfer: { toAccountName: string | null } | null;
};

export type QuickAddAnswer = {
  preview: QuickAddPreview | null;
  /** The text as read, before rules rename it: what to post. */
  entry: { amountCents: number; title: string; dateYmd: string } | null;
};

/** What adding a bank row writes, as the person's rules shape it. */
export type QueueProposal = {
  title: string;
  note: string | null;
  tags: string[];
  /** A rule's split, described ("70% Groceries, 30% Household"). */
  split: string | null;
  reason: 'rule' | 'learned' | null;
};

/** A bank row waiting in the review queue: `GET /api/v1/review-queue`. */
export type QueueRow = {
  id: string;
  bank: string;
  heading: string;
  bankName: string;
  amountCents: number;
  direction: 'in' | 'out';
  date: string;
  account: string;
  pending: boolean;
  /** Offered as a transfer between the person's own accounts. */
  isTransfer: boolean;
  /** What it is booked as when it is not a transfer; its categories are `categories[type]`. */
  type: 'expense' | 'income';
  suggestedCategoryId: string | null;
  asTransfer: QueueProposal;
  asNonTransfer: QueueProposal;
  match: {
    transaction: { id: string; title: string; amountCents: number; date: string };
    tier: 'high' | 'low';
    reasons: string[];
  } | null;
  transferPair: { id: string; heading: string; account: string; date: string; outflow: boolean } | null;
};

/** The bank's later change to a row already added. */
export type QueueRevision = {
  id: string;
  heading: string;
  bank: string;
  approvedAmountCents: number;
  bankAmountCents: number;
  date: string;
};

export type LinkedBank = {
  id: string;
  name: string;
  lastSyncedAt: string | null;
  attention: { kind: string; message: string; actionLabel: string } | null;
};

export type ReviewQueue = {
  total: number;
  rows: QueueRow[];
  revisions: QueueRevision[];
  categories: { expense: { id: string; name: string }[]; income: { id: string; name: string }[] };
  banks: LinkedBank[];
};

export type AlertKind = 'billReminders' | 'chargeAlerts' | 'budgetAlerts';

/** This phone's alert settings on the server: `GET`/`PUT /api/v1/app/device/push`. */
export type AlertRegistration = {
  environment: 'production' | 'development';
  alerts: Record<AlertKind, boolean>;
  hideAmounts: boolean;
};

export type AlertStatus = {
  /** The server has Apple's push key, so it can send to the app at all. */
  available: boolean;
  registration: AlertRegistration | null;
};

/** A recurring bill, pay or transfer as `GET /api/v1/recurring` lists it, with the occurrence it waits on. */
export type RecurringRule = {
  id: string;
  name: string;
  type: TransactionType;
  amountCents: number;
  currency: string;
  cadence: 'weekly' | 'biweekly' | 'semi_monthly' | 'monthly' | 'quarterly' | 'yearly' | 'biennial';
  date: string;
  status: 'overdue' | 'due' | 'upcoming';
  account: string;
  toAccount: string | null;
  category: string | null;
  autoPost: boolean;
  endDate: string | null;
  /** What the rule sheet needs to change it. Added after build 17, with `paused` on the list. */
  accountId?: string;
  transferAccountId?: string | null;
  categoryId?: string;
  firstDay?: number | null;
  secondDay?: number | null;
  beforeWeekend?: boolean;
  note?: string | null;
  cancelUrl?: string | null;
  decideBy?: string | null;
  enabled?: boolean;
  cancelledAt?: string | null;
};

export type RecurringList = {
  today: string;
  rules: RecurringRule[];
  /** Rules turned off or cancelled, by name. Absent from a server that takes no rule changes. */
  paused?: RecurringRule[];
};

export type InsightSection = 'ahead' | 'gap' | 'recurring' | 'habit' | 'saving' | 'improvement' | 'good';

/** One insight as `GET /api/v1/insights` lists it: what the website's Insights page shows. */
export type Insight = {
  key: string;
  section: InsightSection;
  severity: 'high' | 'medium' | 'low';
  title: string;
  body: string;
  monthlyCents: number | null;
  annualCents: number | null;
  savingCents: number | null;
  evidence: { id: string; date: string; title: string | null; amountCents: number; type: TransactionType }[];
  /** The page of the website its button leads to (a path on the server), when it has one. */
  website: { path: string; label: string } | null;
  /** What the phone can do about it itself. Absent from servers before the phone could track one. */
  track?: InsightTrack | null;
  /** Only on a hidden one: snoozed until this day, or null when dismissed for good. */
  hiddenUntil?: string | null;
};

/** The website's "Track it" form, filled in, for a recurring charge it noticed. */
export type RecurringPrefill = {
  name: string;
  type: 'expense' | 'income';
  amountCents: number;
  cadence: RecurringRule['cadence'];
  accountId: string | null;
  categoryId: string;
  nextExpectedDate: string;
  semiMonthly: { firstDay: number; secondDay: number; beforeWeekend: boolean } | null;
};

export type InsightTrack =
  | { kind: 'recurring'; prefill: RecurringPrefill }
  | { kind: 'habit'; habit: string; categoryName: string; trackedCategoryId: string | null };

export type InsightList = { currency: string; snoozeDays: number; insights: Insight[]; hidden: Insight[] };

export type ScoreBand = 'Strong' | 'Good' | 'Fair' | 'Needs work' | 'At risk';

/** The financial score as `GET /api/v1/score` gives it. */
export type FinancialScore =
  | { status: 'insufficient'; currency: string; reason: string }
  | {
      status: 'scored';
      currency: string;
      score: number;
      band: ScoreBand;
      months: string[];
      change: { fromMonth: string; fromScore: number; mover: { label: string; delta: number } | null } | null;
      pillars: { id: string; label: string; score: number | null; band: ScoreBand | null; weight: number; note: string | null }[];
      factors: {
        id: string;
        pillar: string;
        label: string;
        score: number;
        band: ScoreBand;
        weight: number;
        detail: string;
        suggestion: string | null;
      }[];
      suggestions: string[];
      omitted: { label: string; reason: string }[];
      otherCurrencyAccounts: { name: string; currency: string }[];
      emergencyTargetMonths: number;
    };

export type AccountBalance = { cents: number; date: string; source: 'bank' | 'manual' | 'portfolio' };

/** `GET /api/v1/net-worth`: every open account with its balance, and what they add up to. */
export type NetWorth = {
  currency: string;
  assetsCents: number;
  liabilitiesCents: number;
  netCents: number;
  points: { ym: string; label: string; netCents: number }[];
  accounts: {
    id: string;
    name: string;
    type: string;
    typeLabel: string;
    currency: string;
    liability: boolean;
    counted: boolean;
    balance: AccountBalance | null;
  }[];
};

export type NetWorthAccount = NetWorth['accounts'][number];

/** `GET /api/v1/accounts/:id`: the website's account page. */
export type AccountPage = {
  account: { id: string; name: string; type: string; typeLabel: string; currency: string; archived: boolean };
  /** Settings → Accounts' fields, for the Edit sheet. Absent from older servers. */
  settings?: {
    countsAsSavings: boolean;
    creditLimitCents: number | null;
    paymentDueDay: number | null;
    /** A card's or loan's yearly rate in basis points (19.99% is 1999), for the payoff plan. Absent from older servers. */
    interestRateBps?: number | null;
    minimumPaymentCents?: number | null;
  };
  liability: boolean;
  balance: AccountBalance | null;
  history: { ym: string; label: string; cents: number }[];
  thisMonth: { inCents: number; outCents: number };
  card: {
    limitCents: number | null;
    utilization: { pct: number; high: boolean } | null;
    highPct: number;
    dueDay: string | null;
  } | null;
  months: number;
  register: {
    id: string;
    date: string;
    title: string;
    type: TransactionType;
    inCents: number;
    balanceCents: number | null;
    afterReading: boolean;
  }[];
  bank: { institutionName: string; lastSyncedAt: string | null; problem: string | null } | null;
  waitingInQueue: number;
  rules: {
    id: string;
    name: string;
    type: string;
    amountCents: number;
    cadence: string;
    date: string;
    transfer: { otherName: string; into: boolean } | null;
  }[];
  goals: { id: string; name: string; targetCents: number; currency: string; percent: number }[];
  /**
   * Balances the person typed in, newest first, which the phone can delete. Added after build 17;
   * an older server leaves it out and cannot take a balance from the phone either.
   */
  manualBalances?: { id: string; date: string; cents: number }[];
};

export type RegisterRow = AccountPage['register'][number];

/** Which earlier spending the cumulative chart draws beside this month's. */
export type SpendingComparison = 'none' | 'last-month' | 'three-month-average';

/**
 * `GET /api/v1/spending`: the website's Cumulative spending and Spending by category cards for one
 * month. Added after build 17; an older server answers 404 and Home leaves the charts out.
 */
export type Spending = {
  month: string;
  /** The month, year to date or custom range shown; absent from older servers, which show only months. */
  period?: AppPeriod;
  today: string;
  currency: string;
  /** The choices this answer was built with: the phone's own, or the website card's. */
  compareWith: SpendingComparison;
  showSavings: boolean;
  cumulative: {
    /** What each point is; absent (days) from older servers. */
    granularity?: 'day' | 'month';
    /** One per day of the month, or per day or month of a range. */
    days: {
      day: number;
      /** The axis label ("6", "Nov 6", "Mar") and the full one ("Nov 6", "Mar 2026"); absent from older servers. */
      label?: string;
      fullLabel?: string;
      spentCents: number;
      /** Running total; null for days still to come. */
      totalCents: number | null;
      /** Where the budgets (or the last 3 months) say the total would be by then; null with no expected line. */
      expectedCents: number | null;
      /** The bills due that day, which lift the expected line; absent from older servers. */
      bills?: { name: string; cents: number }[];
      comparisonCents: number | null;
    }[];
    totalCents: number;
    expectedBasis: 'budgets' | 'average' | null;
    /** Total less expected, today: positive is over. */
    expectedGapCents: number | null;
    /** Total less the comparison, today: positive is more. Null with nothing to compare with. */
    comparisonGapCents: number | null;
  };
  categories: {
    /** Net spending in the month across every category (Savings not included). */
    totalCents: number;
    /** Slices are category groups (once the person has any) rather than categories. */
    grouped: boolean;
    /** Biggest first; "Other categories" and then Savings last. A negative slice is refunds outweighing spending. */
    /** `categoryId` is on a single category's slice, from servers that have its page. */
    slices: { name: string; cents: number; color: string; kind: 'category' | 'other' | 'savings'; categoryId?: string }[];
    /** Net moved into savings accounts, and how many accounts count as savings; null when the slice is off. */
    savings: { cents: number; accounts: number } | null;
  };
};

/** A one-off plan: a car repair in March, a tax refund in April. */
export type Plan = {
  id: string;
  type: 'expense' | 'income';
  name: string;
  amountCents: number;
  currency: string;
  date: string;
  accountId: string;
  accountName: string;
  categoryId: string;
  categoryName: string;
  note: string | null;
  /** Its date has passed: the website asks "Did this happen?". */
  pastDue: boolean;
};

/** `GET /api/v1/planned`. Added after build 17; an older server answers 404. */
export type PlanList = { today: string; plans: Plan[] };

/** `GET /api/v1/month-review`: the website's monthly review. Added after build 17; an older server answers 404. */
export type MonthReview = {
  month: string;
  currentMonth: string;
  running: boolean;
  currency: string;
  incomeCents: number;
  spendingCents: number;
  netCents: number;
  previousIncomeCents: number;
  previousSpendingCents: number;
  transactionCount: number;
  categories: { categoryName: string; cents: number; previousCents: number }[];
  changes: { categoryName: string; cents: number; previousCents: number }[];
  biggest: { date: string; title: string; cents: number }[];
  budgets: { categoryName: string; spentCents: number; limitCents: number; rollsOver: boolean }[];
  budgetsKept: number;
  bankRowsWaiting: number;
  entriesNeedingReview: number;
  score: number | null;
  previousScore: number | null;
  closedOn: string | null;
};

/** `GET /api/v1/categories/:id/trend`: the website's category page. Added after build 17; an older server answers 404. */
export type CategoryTrend = {
  categoryId: string;
  name: string;
  kind: 'expense' | 'income';
  groupName: string | null;
  currency: string;
  /** Oldest first, up to 24 months, this one last. Empty when nothing was filed in that time. */
  months: { month: string; label: string; cents: number; budgetCents: number | null }[];
  averageCents: number | null;
  averageMonths: number;
  thisMonth: { cents: number; paceCents: number | null; budgetCents: number | null } | null;
  payees: { key: string; label: string; cents: number; count: number }[];
  biggest: { id: string; date: string; title: string; cents: number; split: boolean }[];
};

/** `GET /api/v1/merchants?key=`: the website's payee page. Added after build 17; an older server answers 404. */
export type MerchantActivity = {
  key: string;
  label: string;
  currency: string;
  firstDate: string;
  lastDate: string;
  spentCents: number;
  receivedCents: number;
  count: number;
  averageCents: number | null;
  months: { month: string; label: string; spentCents: number; receivedCents: number }[];
  categories: { categoryName: string; spentCents: number }[];
  /** Newest first; at most 200, while `count` counts them all. */
  transactions: {
    id: string;
    date: string;
    title: string;
    type: 'expense' | 'income';
    amountCents: number;
    /** Null for a split entry. */
    categoryName: string | null;
    split: boolean;
  }[];
};

/** `POST /api/v1/rules`: the rule made, and how many past entries applying it would change. */
export type MadeRule = { id: string; matches: number };

/** One rule from `GET /api/v1/rules`, in the order they run. */
export type AppRule = {
  id: string;
  enabled: boolean;
  /** Its place in the order, from 1. */
  position: number;
  /** Settings → Rules' description: "Title contains “tim”, expenses only". */
  condition: string;
  /** "category → Coffee, tag + Treats". */
  actions: string;
  match: 'contains' | 'is' | 'starts_with';
  texts: string[];
  /** null matches expenses and income alike. */
  type: 'expense' | 'income' | null;
  accountId: string | null;
  categoryId: string | null;
  rename: string | null;
  tag: string | null;
  /** What the rule sets that only the website edits ("a split", "a note"); kept by a change here. */
  alsoOnWebsite: string[];
};

export type RuleList = { max: number; rules: AppRule[] };

/** `GET`/`PATCH /api/v1/rules/:id`: the rule, how many there are, and how many past entries Apply would change. */
export type RuleDetail = { rule: AppRule; count: number; matches: number | null };

/** `GET /api/v1/rules/suggestions`: learned Title → Category combos no rule decides yet, newest first. */
export type RuleSuggestions = { total: number; suggestions: { title: string; categoryId: string; categoryName: string }[] };

export type GoalStatus = 'reached' | 'overdue' | 'on-track' | 'behind' | 'needs' | 'open' | 'no-balance';

/** One goal from `GET /api/v1/goals`, with the Savings goals card's figures. */
export type SavingsGoal = {
  id: string;
  name: string;
  targetCents: number;
  targetDate: string | null;
  /** The account whose balance it follows; null when it is tracked by hand. */
  account: { id: string; name: string; archived: boolean } | null;
  currency: string;
  manualSavedCents: number;
  /** Null with a linked account that has no balance yet. */
  savedCents: number | null;
  remainingCents: number;
  percent: number;
  status: GoalStatus;
  monthsLeft: number | null;
  monthlyNeededCents: number | null;
  monthlyPaceCents: number | null;
  monthlyTransferCents: number | null;
  projectedDate: string | null;
  paceSource: 'balance' | 'transfers' | null;
};

/** `GET /api/v1/goals`. Added after build 17; an older server answers 404. */
export type SavingsGoals = {
  today: string;
  accounts: { id: string; name: string; type: string }[];
  goals: SavingsGoal[];
};

/** What a search finds, from `GET /api/v1/search`'s first page. */
export type SearchTotals = { count: number; spentCents: number; receivedCents: number };

/** `GET /api/v1/search`: the list's page, plus the totals on the first one. Added after build 17. */
export type SearchPage = TransactionPage & { currency: string; totals: SearchTotals | null };

/** One saved search from `GET /api/v1/saved-searches`, with its filters and what it finds now. */
export type SavedSearch = SearchTotals & {
  id: string;
  name: string;
  q: string | null;
  type: TransactionType | null;
  accountId: string | null;
  categoryId: string | null;
  tagId: string | null;
  /** "12 transactions · Spent $340.00", the website's line under the name. */
  summary: string;
};

export type SavedSearches = { currency: string; searches: SavedSearch[] };

/** One line of `GET /api/v1/bills/forecast`: a rule's or a plan's occurrence, or a card's payment. */
export type ForecastEntry = {
  key: string;
  /** The recurring rule, the plan (`planned`), or the card's account. */
  sourceId: string;
  name: string;
  type: TransactionType;
  /** Null for a card payment with neither a balance nor a minimum on record. */
  amountCents: number | null;
  overdue: boolean;
  missedSince: string | null;
  planned: boolean;
  /** The category, or "Chequing to Savings" for a transfer; empty for a card payment. */
  label: string;
  card: { owedCents: number | null; minimumCents: number | null } | null;
  decideBy: string | null;
};

/** `GET /api/v1/bills/forecast`, the website's Upcoming bills card. Added after build 17. */
export type BillsForecast = {
  today: string;
  currency: string;
  days: number;
  includeTransfers: boolean;
  /** Rules on, open plans and card payments; zero means there is nothing to forecast from. */
  sources: number;
  incomeCents: number;
  expenseCents: number;
  netCents: number;
  groups: { date: string; runningNetCents: number; entries: ForecastEntry[] }[];
};

/** A bill, pay, plan, transfer or card payment still due on a calendar day. */
export type CalendarBill = {
  name: string;
  type: TransactionType;
  cents: number;
  overdue: boolean;
  planned: boolean;
  cardPayment: boolean;
};

export type CalendarDay = {
  date: string;
  day: number;
  /** False for the days that pad the first and last week. */
  inMonth: boolean;
  spentCents: number;
  incomeCents: number;
  count: number;
  bills: CalendarBill[];
};

/** `GET /api/v1/calendar?month=`, the website's Calendar card. Added after build 17. */
export type CalendarMonth = {
  month: string;
  today: string;
  currency: string;
  spentCents: number;
  incomeCents: number;
  /** The day with the most spending, or null in a month with none. */
  busiest: string | null;
  /** Sunday first. */
  weeks: CalendarDay[][];
};

/** `GET /api/v1/alert-timing`: when the alerts come, as the website's Settings → Notifications has it. */
export type AlertTiming = {
  /** The server can send email; without it only phones get alerts, and the digest stays off. */
  emailAvailable: boolean;
  /** Days before a bill to remind; null is off. */
  billReminderDays: number | null;
  billReminderOptions: number[];
  /** A charge at or over this alerts; null leaves that check off. */
  chargeThresholdCents: number | null;
  chargeUnusual: boolean;
  digest: 'off' | 'weekly' | 'monthly';
  budgetAlertEmail: boolean;
};

export type RegisteredAccountType = 'TFSA' | 'RRSP' | 'FHSA';

/** This year's room for one registered account type, as the Investments card works it out. */
export type RoomYear = {
  accountType: RegisteredAccountType;
  /** The room year: an RRSP's runs to day 60 of the next calendar year. */
  year: number;
  startingRoomCents: number | null;
  /** Entered from CRA, estimated by rolling an earlier figure forward, or unknown. */
  source: 'entered' | 'estimated' | 'unknown';
  estimatedFromYear: number | null;
  contributedCents: number;
  withdrawnCents: number;
  remainingCents: number | null;
  overCents: number;
  penaltyExcessCents: number;
  /** What going over costs, when it is over. */
  overText: string | null;
  /** Figures entered from CRA, newest year first. */
  entries: { id: string; year: number; roomCents: number }[];
};

/** A money-weighted return: annualized from a year up, the window's own below. Null when it can't be worked out. */
export type ReturnRate = { rate: number; annualized: boolean } | null;

export type InvestmentReturn = {
  /** Null for the All together row. */
  accountId: string | null;
  name: string;
  currency: string;
  valueCents: number;
  thisYear: ReturnRate;
  twelveMonths: ReturnRate;
};

export type InvestmentActivity = {
  /** `transfer`: a deposit into a TFSA, RRSP or FHSA that does not count toward room yet. */
  kind: 'contribution' | 'withdrawal' | 'value' | 'transfer';
  id: string;
  /** Null on a transfer. */
  accountId: string | null;
  accountName: string;
  currency: string;
  /** Positive: what went in or out, the value, or what the transfer brought in. */
  amountCents: number;
  date: string;
  /** The note, or a transfer's title. */
  note: string | null;
  /** A contribution recorded from a transfer with Count toward room. */
  fromTransfer: boolean;
};

/** `GET /api/v1/investments`: the website's Investments card. */
export type Investments = {
  currency: string;
  today: string;
  /** Every open account, for the forms. */
  accounts: { id: string; name: string; type: string; currency: string; registered: boolean }[];
  room: RoomYear[];
  returns: InvestmentReturn[];
  /** Newest first. */
  activity: InvestmentActivity[];
};

/** `GET /api/v1/reports`: the website's Reports page. On servers that list `reports` in `/api/v1/me`. */
export type Reports = {
  currency: string;
  period: { key: string; label: string; from: string; to: string; toDate: boolean; custom: boolean };
  periodOptions: { key: string; label: string }[];
  totals: { incomeCents: number; spendingCents: number; netCents: number; toSavingsCents: number | null };
  months: { ym: string; label: string; incomeCents: number; spendingCents: number; netCents: number; toSavingsCents: number | null }[];
  cashFlow: {
    sources: { name: string; kind: 'income' | 'refunds' | 'shortfall'; cents: number }[];
    uses: { name: string; kind: 'expense' | 'savings' | 'saved'; cents: number }[];
  };
  yearOverYear: {
    rows: { categoryId: string; categoryName: string; currentCents: number; previousCents: number; changeRatio: number | null }[];
    currentTotalCents: number;
    previousTotalCents: number;
  };
  payees: ReportMerchant[];
  payers: ReportMerchant[];
  otherCurrencyNote: string;
  netWorth: { points: { ym: string; label: string; netCents: number; assetsCents: number; liabilitiesCents: number }[] };
  projection: {
    days: number[];
    netCents: number[];
    includesTransfers: boolean;
    rulesLeftOut: number;
    accounts: {
      accountId: string;
      name: string;
      liability: boolean;
      currentCents: number;
      asOf: string;
      projectedCents: number[];
      belowZero: { date: string; lowestCents: number } | null;
    }[];
  } | null;
};

export type ReportMerchant = { key: string; name: string; count: number; spentCents: number; receivedCents: number; lastDate: string };

/** `GET /api/v1/reports/year`: the website's year-end page. On servers that list `year-end` in `/api/v1/me`. */
export type YearEnd = {
  /** Years with activity, newest first. */
  years: string[];
  year: number;
  currency: string;
  /** True while the year is still running: everything is to today. */
  toDate: boolean;
  from: string;
  to: string;
  totals: { incomeCents: number; spendingCents: number; netCents: number; entries: number };
  /** Spending against the same dates a year before, in percent; null when there was none then. */
  spendingChangePercent: number | null;
  biggestMonth: { month: string; label: string; spendingCents: number } | null;
  months: { month: string; label: string; incomeCents: number; spendingCents: number }[];
  topCategories: { name: string; cents: number; changeRatio: number | null }[];
  topPayees: { key: string; name: string; spentCents: number }[];
  /** Tax-looking tags first. */
  tags: { tagId: string; name: string; taxRelated: boolean; count: number; spentCents: number; receivedCents: number }[];
  registered: { accountId: string; name: string; typeLabel: string; contributedCents: number; withdrawnCents: number }[];
};

/** `GET /api/v1/debt-payoff`: the website's Debt payoff page. On servers that list `debt-payoff` in `/api/v1/me`. */
export type DebtPayoff = {
  currency: string;
  accounts: {
    id: string;
    name: string;
    type: string;
    typeLabel: string;
    /** Yearly rate in basis points: 19.99% is 1999. Null until it is set. */
    interestRateBps: number | null;
    minimumPaymentCents: number | null;
    /** Null when there is no balance in the home currency yet. */
    owed: { cents: number; date: string } | null;
    utilization: { pct: number; high: boolean } | null;
  }[];
  /** Debts with no rate or minimum yet: counted as interest-free with no minimum. */
  missing: string[];
  totalOwedCents: number;
  minimumsCents: number;
  /** What the plans pay each month: the amount asked for, never less than the minimums. */
  monthlyCents: number;
  strategies: DebtStrategy[];
};

export type DebtStrategy = {
  id: 'avalanche' | 'snowball' | 'minimums';
  label: string;
  hint: string;
  /** Null when it is never paid off at this amount. */
  months: number | null;
  /** "March 2028". */
  debtFree: string | null;
  totalInterestCents: number;
  payoffOrder: { id: string; name: string; month: number; label: string }[];
};

/** `GET /api/v1/categories?details=1`: Settings → Categories. On servers that list `category-edits` in `/api/v1/me`. */
export type CategoryDetail = Category & {
  groupName: string | null;
  /** Need or want for the score's 50/30/20 split; null while the score guesses from the name. */
  spendingRole: 'need' | 'want' | null;
  /** Entries, split parts, recurring rules and plans in it: deleting it moves them to another category. */
  uses: number;
};

/** `GET /api/v1/budgets/suggestions`: the website's Suggest budgets. */
export type BudgetSuggestions = {
  currency: string;
  /** Every expense category's budget this month. */
  currentBudgets: { categoryId: string; limitCents: number }[];
  sets: BudgetSuggestionSet[];
};

export type BudgetSuggestionSet = {
  window: number;
  months: { month: string; label: string }[];
  /** "Jun 2026 to Oct 2026"; null with no full month yet. */
  span: string | null;
  averageIncomeCents: number;
  rows: {
    categoryId: string;
    categoryName: string;
    suggestedCents: number;
    /** Spend in each of `months`, in order. */
    monthlyCents: number[];
    /** Months well above the typical one, which the suggestion passes over. */
    spikeMonths: string[];
    currentLimitCents: number | null;
  }[];
};

/** `GET /api/v1/accounts/:id/reconcile`: the website's Reconcile with a statement. On servers that list `reconcile`. */
export type Reconcile = {
  account: { id: string; name: string; currency: string; liability: boolean };
  from: string;
  to: string;
  openingCents: number | null;
  closingCents: number | null;
  /** Null until both balances are given. */
  check: {
    moneyInCents: number;
    moneyOutCents: number;
    expectedClosingCents: number;
    /** Statement closing less what the log arrives at: zero when they agree. */
    differenceCents: number;
    statementShows: 'more' | 'less' | null;
    waitingInQueue: number;
    /** Oldest first. `inCents` is from the account's side. */
    rows: { id: string; date: string; title: string; inCents: number; balanceCents: number }[];
  } | null;
  /** Newest first. */
  history: { id: string; from: string; to: string; openingCents: number; closingCents: number }[];
};
