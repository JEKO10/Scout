/** A request refused by a usage limit: its message is safe to show the user */
export class AiLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiLimitError";
  }
}
