// expect: unicorn/prefer-set-has error
const allowed = [1, 2, 3];
const isAllowed = (x: number) => allowed.includes(x);
void isAllowed;
