import test from "node:test";
import assert from "node:assert/strict";
import { getCachedSupplierList, type SupplierCache } from "../src/supplier-cache";

function memoryCache(): SupplierCache {
  const values = new Map<string, string>();
  return {
    async get<T>(key: string, type: "json"): Promise<T | null> {
      if (type !== "json") throw new Error("unexpected cache type");
      const value = values.get(key);
      return value ? JSON.parse(value) as T : null;
    },
    async put(key: string, value: string): Promise<void> {
      values.set(key, value);
    },
  };
}

test("supplier cache is isolated by company UUID", async () => {
  const cache = memoryCache();
  let loadsA = 0;
  let loadsB = 0;
  const a1 = await getCachedSupplierList(cache, "company-a", 50, async () => {
    loadsA++;
    return [{ name: "Supplier A" }];
  });
  const a2 = await getCachedSupplierList(cache, "company-a", 50, async () => {
    loadsA++;
    return [{ name: "Wrong replacement" }];
  });
  const b1 = await getCachedSupplierList(cache, "company-b", 50, async () => {
    loadsB++;
    return [{ name: "Supplier B" }];
  });

  assert.equal(a1.source, "database");
  assert.equal(a2.source, "cache");
  assert.deepEqual(a2.rows, [{ name: "Supplier A" }]);
  assert.equal(b1.source, "database");
  assert.deepEqual(b1.rows, [{ name: "Supplier B" }]);
  assert.equal(loadsA, 1);
  assert.equal(loadsB, 1);
});

test("supplier cache failures fall back to the authoritative loader", async () => {
  const failingCache: SupplierCache = {
    async get() { throw new Error("KV unavailable"); },
    async put() { throw new Error("KV unavailable"); },
  };
  const result = await getCachedSupplierList(failingCache, "company-a", 50, async () => [{ id: 1 }]);
  assert.equal(result.source, "database");
  assert.deepEqual(result.rows, [{ id: 1 }]);
});
