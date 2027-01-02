// SPDX-License-Identifier: MPL-2.0
import {test} from "node:test";
import assert from "node:assert/strict";
import {saveConversion} from "../src/document-save.ts";

function operation() {
  const request = {kind: "yaml-blocks", direction: "from-source" as const};
  const calls: string[] = [];
  return {
    request, count: 2, unavailable: "unavailable", current: () => true, calls,
    prepare: async () => ({summary: "preview"}),
    check: () => ({capability: {request, label: "Blocks", available: true}, count: 2}),
    lock() {calls.push("lock");},
    async commit() {calls.push("commit");}
  };
}

test("cancelled or changed batches cannot take the commit lock", async () => {
  const op = operation();
  const saving = saveConversion(op);
  op.current = () => false;
  assert.deepEqual(await saving, {status: "cancelled"});
  await assert.rejects(saveConversion({...op, current: () => true, count: 3}), /unavailable/);
  assert.deepEqual(op.calls, []);
});

test("only confirmed rollback offers another prepare; a stale candidate is never retried", async () => {
  for (const rollbackSucceeded of [true, false]) {
    const op = operation();
    const cause = {rollbackSucceeded};
    const result = await saveConversion({...op, async commit() {throw cause;}});
    assert.deepEqual(result, {status: "failed", cause, retry: rollbackSucceeded ? op.request : null});
    assert.deepEqual(op.calls, ["lock"]);
  }
});
