// expect: unicorn/no-array-reduce error
const total = [1, 2, 3].reduce((a, b) => Math.max(a, b), 0);
