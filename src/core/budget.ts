// Rule 9: every task runs on budgets. Exceeding one stops the task with a clear reason.

export interface Budgets {
  readonly maxSteps: number;
  readonly maxMinutes: number;
  readonly maxTokens: number;
  readonly maxDelegationsPerTask: number;
}

export class BudgetExceeded extends Error {
  override readonly name = 'BudgetExceeded';
}

export class Budget {
  steps = 0;
  tokens = 0;
  delegations = 0;
  private readonly started: number;

  constructor(
    readonly limits: Budgets,
    private readonly now: () => number = Date.now,
  ) {
    this.started = now();
  }

  step(): void {
    this.steps += 1;
    if (this.steps > this.limits.maxSteps) throw new BudgetExceeded(`stopped after ${this.limits.maxSteps} steps (budgets.maxSteps)`);
    if (this.elapsedMinutes() > this.limits.maxMinutes) throw new BudgetExceeded(`stopped after ${this.limits.maxMinutes} minutes (budgets.maxMinutes)`);
  }

  /** Rough count: four characters per token. */
  addText(text: string): void {
    this.tokens += Math.ceil(text.length / 4);
    if (this.tokens > this.limits.maxTokens) throw new BudgetExceeded(`stopped at about ${this.limits.maxTokens} tokens (budgets.maxTokens)`);
  }

  delegation(): void {
    if (this.delegations >= this.limits.maxDelegationsPerTask) throw new BudgetExceeded(`at most ${this.limits.maxDelegationsPerTask} delegations per task (budgets.maxDelegationsPerTask)`);
    this.delegations += 1;
  }

  elapsedMinutes(): number {
    return (this.now() - this.started) / 60_000;
  }

  summary(): string {
    const l = this.limits;
    return `steps ${this.steps}/${l.maxSteps} · about ${this.tokens}/${l.maxTokens} tokens · delegations ${this.delegations}/${l.maxDelegationsPerTask} · ${this.elapsedMinutes().toFixed(1)}/${l.maxMinutes} min`;
  }
}
