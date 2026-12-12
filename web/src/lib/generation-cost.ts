import { isCNYAmountInput } from "./money";

// Prices and stored task amounts use four decimal places. Keep fractional
// seconds until the per-task rounding step, then sum the rounded task amounts.
export function estimateTaskCost(price: string | undefined, count: number, units = 1, references: (number | undefined)[] = []) {
    if (price === undefined || !isCNYAmountInput(price) || !Number.isInteger(count) || count < 1 || !Number.isInteger(units) || units < 1) return;
    const rate = BigInt(Math.round(Number(price) * 10000));
    let scale = BigInt(1);
    let quantity = BigInt(units);
    for (const duration of references) {
        if (!duration || !Number.isFinite(duration) || duration < 0) return;
        const [whole, fraction = ""] = duration.toLocaleString("en-US", { useGrouping: false, maximumFractionDigits: 20 }).split(".");
        const divisor = BigInt(10) ** BigInt(fraction.length);
        if (divisor > scale) {
            quantity *= divisor / scale;
            scale = divisor;
        }
        quantity += BigInt(whole + fraction) * (scale / divisor);
    }
    const amount = Number((rate * quantity + scale / BigInt(2)) / scale);
    if (amount > 999999999999) return;
    return { amount: amount / 10000, total: amount * count / 10000 };
}
