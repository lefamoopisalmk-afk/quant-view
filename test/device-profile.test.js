import { test } from "node:test";
import assert from "node:assert/strict";
import { defaultBarCount } from "../public/lib/device-profile.js";

test("chart defaults to fewer bars on phones and low-resource devices", () => {
  assert.equal(
    defaultBarCount({
      width: 390,
      deviceMemory: 8,
      hardwareConcurrency: 8,
    }),
    1200,
  );
  assert.equal(
    defaultBarCount({
      width: 1200,
      deviceMemory: 4,
      hardwareConcurrency: 8,
    }),
    1200,
  );
  assert.equal(
    defaultBarCount({
      width: 1200,
      deviceMemory: 8,
      hardwareConcurrency: 4,
    }),
    1200,
  );
  assert.equal(
    defaultBarCount({
      width: 1200,
      deviceMemory: 8,
      hardwareConcurrency: 8,
    }),
    3000,
  );
});
