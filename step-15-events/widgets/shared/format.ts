// Number formats shared by the widgets. The data is always US dollars.
const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const count = new Intl.NumberFormat("en-US");

export const formatMoney = (n: number) => money.format(n);
export const formatCount = (n: number) => count.format(n);
