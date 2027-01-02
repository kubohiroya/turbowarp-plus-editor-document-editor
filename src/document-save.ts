// SPDX-License-Identifier: MPL-2.0
import type {DocumentAdapter, DocumentSnapshot, RepresentationOption} from "./types.ts";

type Request = NonNullable<RepresentationOption["request"]>;
type Candidate = Awaited<ReturnType<NonNullable<DocumentAdapter["prepareRepresentation"]>>>;
type SaveGuard = {current(): boolean; lock(): void};

/** Preparation can be cancelled. Once locked, the owner must finish the mutation. */
export async function saveSource(owner: DocumentAdapter, snapshot: DocumentSnapshot,
  source: string, guard: SaveGuard) {
  const prepared = await owner.prepare(snapshot, source);
  if (!guard.current()) return false;
  guard.lock();
  await owner.commit(snapshot, prepared);
  return guard.current();
}

type Conversion = SaveGuard & {
  request: Request;
  count?: number;
  unavailable: string;
  prepare(): Promise<Candidate>;
  check(): {capability?: RepresentationOption; count?: number};
  commit(candidate: Candidate): Promise<unknown>;
};

type ConversionResult =
  | {status: "cancelled" | "saved"}
  | {status: "failed"; cause: unknown; retry: Request | null};

/** A lost capability or changed batch invalidates the confirmation, even after preparation. */
export async function saveConversion(operation: Conversion): Promise<ConversionResult> {
  const candidate = await operation.prepare();
  if (!operation.current()) return {status: "cancelled"};
  const {capability, count} = operation.check();
  if (!capability?.available || capability.request?.kind !== operation.request.kind ||
    capability.request.direction !== operation.request.direction || count !== operation.count)
    throw new Error(operation.unavailable);
  if (!candidate || typeof candidate.summary !== "string" || !candidate.summary)
    throw new Error("The owner did not provide a conversion summary.");
  operation.lock();
  try {
    await operation.commit(candidate);
  } catch (cause) {
    if (!operation.current()) return {status: "cancelled"};
    // A failed commit may consume the candidate. Only a confirmed rollback can retry the request.
    const rolledBack = typeof cause === "object" && cause !== null &&
      "rollbackSucceeded" in cause && cause.rollbackSucceeded === true;
    return {status: "failed", cause, retry: rolledBack ? operation.request : null};
  }
  return {status: operation.current() ? "saved" : "cancelled"};
}
