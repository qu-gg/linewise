/** One-entry memo for review summaries keyed by the journal revision. */
export class ChangesCache<Value> {
  private key: string | undefined;
  private value: Value | undefined;

  get(key: string, build: () => Value): Value {
    if (this.key === key && this.value !== undefined) return this.value;
    const value = build();
    this.key = key;
    this.value = value;
    return value;
  }
}
