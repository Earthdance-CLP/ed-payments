/** Whether two stored values (a checkout's context, say) are the same, field by field; a field set to undefined counts as missing, as Convex stores it. */
export function sameValue(a, b) {
    if (Object.is(a, b))
        return true;
    if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null || Array.isArray(a) !== Array.isArray(b))
        return false;
    const x = a;
    const y = b;
    const keys = (o) => Object.keys(o).filter((k) => o[k] !== undefined);
    const xk = keys(x);
    return xk.length === keys(y).length && xk.every((k) => Object.hasOwn(y, k) && sameValue(x[k], y[k]));
}
//# sourceMappingURL=values.js.map