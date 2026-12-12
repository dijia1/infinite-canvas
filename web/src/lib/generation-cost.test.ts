import assert from "node:assert/strict";
import test from "node:test";

import cases from "@/test-utils/generation-cost-cases.json";
import { flashVideoModel } from "@/test-utils/flash-video";
import { estimateTaskCost } from "./generation-cost";
import { billableVideoReferences, estimateVideoAmount } from "./video-config";

const videoSchemas = new Map([
    [flashVideoModel.type, flashVideoModel.videoRequestSchema!],
    ["apimart-video-happywan", { ...flashVideoModel.videoRequestSchema!, billReferenceVideoDuration: true }],
]);

// The service tests consume the same cases using the registered model contracts.
for (const row of cases) {
    test(`cost matches the task snapshot and sum for ${row.model} ${row.resolution} at ${row.price}`, () => {
        const schema = videoSchemas.get(row.model);
        const estimate = row.seconds === undefined
            ? estimateTaskCost(row.price, row.count)
            : estimateVideoAmount(row.price, row.seconds, billableVideoReferences(schema!, row.references), row.count);
        assert.equal(estimate?.amount, Number(row.amount));
        assert.equal(estimate?.total, Number(row.total));
    });
}

test("invalid prices and missing durations cannot produce a free or partial estimate", () => {
    assert.deepEqual(estimateTaskCost("0", 2), { amount: 0, total: 0 });
    for (const price of [undefined, "", "-0.01", "0.00001"]) assert.equal(estimateTaskCost(price, 1), undefined);
    for (const duration of [undefined, 0, -1, NaN, Infinity]) assert.equal(estimateTaskCost("1", 1, 5, [1, duration]), undefined);
    assert.equal(estimateTaskCost("99999999.9999", 1, 2), undefined);
    assert.equal(estimateTaskCost("1", 1.5), undefined);
    assert.equal(estimateTaskCost("1", 2, 0), undefined);
});
