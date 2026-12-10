// Order keys (docs/superpowers/specs/2026-12-02-remote-sync-design.md, 3.1): strings that sort
// notes and folders by plain code-unit comparison, with room for a key between any two, so moving
// one item rewrites only that item. The scheme is the usual fractional index in base 62: a head
// letter giving the length of an integer part ("a0" … "az", "b00" …; "Zz" … below "a0"), then an
// optional fraction that never ends in "0".

const DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const ZERO = DIGITS[0];
const LAST = DIGITS[DIGITS.length - 1];
const SMALLEST_INTEGER = `A${ZERO.repeat(26)}`;

function compareOrderKeys(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function integerLength(head) {
  if (head >= "a" && head <= "z") {
    return head.charCodeAt(0) - "a".charCodeAt(0) + 2;
  }
  if (head >= "A" && head <= "Z") {
    return "Z".charCodeAt(0) - head.charCodeAt(0) + 2;
  }
  throw new Error(`Invalid order key head: ${head}`);
}

function integerPart(key) {
  const length = integerLength(key[0]);
  if (length > key.length) {
    throw new Error(`Invalid order key: ${key}`);
  }
  return key.slice(0, length);
}

function validateKey(key) {
  if (typeof key !== "string" || key === "" || key === SMALLEST_INTEGER) {
    throw new Error(`Invalid order key: ${key}`);
  }
  if ([...key].some((character) => !DIGITS.includes(character))) {
    throw new Error(`Invalid order key: ${key}`);
  }
  const integer = integerPart(key);
  if (key.length > integer.length && key.endsWith(ZERO)) {
    throw new Error(`Invalid order key: ${key}`);
  }
}

function isOrderKey(value) {
  try {
    validateKey(value);
    return true;
  } catch {
    return false;
  }
}

// A fraction strictly between fractions `a` and `b` (b null: no upper end).
function midpoint(a, b) {
  if (b !== null) {
    let common = 0;
    while ((a[common] ?? ZERO) === b[common]) {
      common += 1;
    }
    if (common > 0) {
      return b.slice(0, common) + midpoint(a.slice(common), b.slice(common));
    }
  }
  const digitA = a ? DIGITS.indexOf(a[0]) : 0;
  const digitB = b !== null ? DIGITS.indexOf(b[0]) : DIGITS.length;
  if (digitB - digitA > 1) {
    return DIGITS[Math.round((digitA + digitB) / 2)];
  }
  if (b !== null && b.length > 1) {
    return b.slice(0, 1);
  }
  return DIGITS[digitA] + midpoint(a.slice(1), null);
}

function incrementInteger(integer) {
  const [head, ...digits] = integer.split("");
  let carry = true;
  for (let index = digits.length - 1; carry && index >= 0; index -= 1) {
    const next = DIGITS.indexOf(digits[index]) + 1;
    if (next === DIGITS.length) {
      digits[index] = ZERO;
    } else {
      digits[index] = DIGITS[next];
      carry = false;
    }
  }
  if (!carry) {
    return head + digits.join("");
  }
  if (head === "Z") {
    return `a${ZERO}`;
  }
  if (head === "z") {
    return null;
  }
  const nextHead = String.fromCharCode(head.charCodeAt(0) + 1);
  if (nextHead > "a") {
    digits.push(ZERO);
  } else {
    digits.pop();
  }
  return nextHead + digits.join("");
}

function decrementInteger(integer) {
  const [head, ...digits] = integer.split("");
  let borrow = true;
  for (let index = digits.length - 1; borrow && index >= 0; index -= 1) {
    const next = DIGITS.indexOf(digits[index]) - 1;
    if (next === -1) {
      digits[index] = LAST;
    } else {
      digits[index] = DIGITS[next];
      borrow = false;
    }
  }
  if (!borrow) {
    return head + digits.join("");
  }
  if (head === "a") {
    return `Z${LAST}`;
  }
  if (head === "A") {
    return null;
  }
  const nextHead = String.fromCharCode(head.charCodeAt(0) - 1);
  if (nextHead < "Z") {
    digits.push(LAST);
  } else {
    digits.pop();
  }
  return nextHead + digits.join("");
}

// A key strictly between `a` and `b`; null for either means no bound on that side.
function keyBetween(a = null, b = null) {
  if (a !== null) {
    validateKey(a);
  }
  if (b !== null) {
    validateKey(b);
  }
  if (a !== null && b !== null && a >= b) {
    throw new Error(`Order key ${a} is not below ${b}`);
  }
  if (a === null) {
    if (b === null) {
      return `a${ZERO}`;
    }
    const integerB = integerPart(b);
    const fractionB = b.slice(integerB.length);
    if (integerB === SMALLEST_INTEGER) {
      return integerB + midpoint("", fractionB);
    }
    if (integerB < b) {
      return integerB;
    }
    const decremented = decrementInteger(integerB);
    if (decremented === null) {
      throw new Error("Cannot make an order key below the smallest one");
    }
    return decremented;
  }
  const integerA = integerPart(a);
  const fractionA = a.slice(integerA.length);
  if (b === null) {
    const incremented = incrementInteger(integerA);
    return incremented === null ? integerA + midpoint(fractionA, null) : incremented;
  }
  const integerB = integerPart(b);
  const fractionB = b.slice(integerB.length);
  if (integerA === integerB) {
    return integerA + midpoint(fractionA, fractionB);
  }
  const incremented = incrementInteger(integerA);
  if (incremented === null) {
    throw new Error("Cannot make an order key above the largest one");
  }
  return incremented < b ? incremented : integerA + midpoint(fractionA, null);
}

// `count` keys in order, strictly between `a` and `b`.
function keysBetween(a = null, b = null, count = 1) {
  if (count <= 0) {
    return [];
  }
  if (count === 1) {
    return [keyBetween(a, b)];
  }
  if (b === null) {
    const keys = [];
    let key = a;
    for (let index = 0; index < count; index += 1) {
      key = keyBetween(key, null);
      keys.push(key);
    }
    return keys;
  }
  if (a === null) {
    const keys = [];
    let key = b;
    for (let index = 0; index < count; index += 1) {
      key = keyBetween(null, key);
      keys.push(key);
    }
    return keys.reverse();
  }
  const half = Math.floor(count / 2);
  const middle = keyBetween(a, b);
  return [...keysBetween(a, middle, half), middle, ...keysBetween(middle, b, count - half - 1)];
}

// The indices of the longest run of `keys` (in list order) that already ascend; null keys never
// count. Those items keep their keys when the list is put into this order.
function longestAscendingRun(keys) {
  const tails = [];
  const previous = new Array(keys.length).fill(-1);
  for (let index = 0; index < keys.length; index += 1) {
    const key = keys[index];
    if (key === null) {
      continue;
    }
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (keys[tails[middle]] < key) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }
    previous[index] = low > 0 ? tails[low - 1] : -1;
    tails[low] = index;
  }
  const run = new Set();
  let index = tails.length ? tails[tails.length - 1] : -1;
  while (index >= 0) {
    run.add(index);
    index = previous[index];
  }
  return run;
}

// New keys that put `keys` (in the wanted order; null for an item with no key yet) in ascending
// order while changing as few as possible. Returns the full list of keys in the same order.
function rekeyInOrder(keys) {
  const valid = keys.map((key) => (isOrderKey(key) ? key : null));
  const keep = longestAscendingRun(valid);
  const result = [...valid];
  let index = 0;
  while (index < result.length) {
    if (keep.has(index)) {
      index += 1;
      continue;
    }
    let end = index;
    while (end < result.length && !keep.has(end)) {
      end += 1;
    }
    const lower = index > 0 ? result[index - 1] : null;
    const upper = end < result.length ? result[end] : null;
    const fresh = keysBetween(lower, upper, end - index);
    for (let offset = 0; offset < fresh.length; offset += 1) {
      result[index + offset] = fresh[offset];
    }
    index = end;
  }
  return result;
}

module.exports = {
  compareOrderKeys,
  isOrderKey,
  keyBetween,
  keysBetween,
  rekeyInOrder,
};
