/** Expected asynchronous work: retain the cursor and poll the existing task. */
export class DeliveryPendingError extends Error {
  constructor() {
    super("A2A task pending");
    this.name = "DeliveryPendingError";
  }
}
