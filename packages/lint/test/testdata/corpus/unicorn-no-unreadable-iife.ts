// expect: unicorn/no-unreadable-iife error
const r = ((n: number) => (n > 0.5 ? 1 : 2))(Math.random());
void r;
