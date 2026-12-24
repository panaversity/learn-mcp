declare module "better-auth" {
  export const betterAuth: (...args: any[]) => any;
}
declare module "better-auth/plugins" {
  export const organization: (...args: any[]) => any;
  export const jwt: (...args: any[]) => any;
  export const mcp: (...args: any[]) => any;
}
