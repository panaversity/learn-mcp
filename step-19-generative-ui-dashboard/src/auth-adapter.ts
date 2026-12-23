import { auth } from "./auth";

export type AuthAdapterWhere = {
  field: string;
  value: unknown;
  operator?: "eq" | "in" | "lt" | "lte" | "gt" | "gte" | "contains" | "starts_with" | "ends_with";
};

export type AuthAdapter = {
  findOne<T>(options: { model: string; where: AuthAdapterWhere[] }): Promise<T | null>;
  findMany<T>(options: { model: string; where: AuthAdapterWhere[]; limit?: number }): Promise<T[]>;
  count(options: { model: string; where: AuthAdapterWhere[] }): Promise<number>;
  create<T>(options: { model: string; data: Record<string, unknown>; forceAllowId?: boolean }): Promise<T | null>;
  // Better Auth's adapter delete returns nothing; verify the row is gone yourself.
  delete(options: { model: string; where: AuthAdapterWhere[] }): Promise<void>;
};

type AuthContext = {
  adapter: AuthAdapter;
  generateId: (options: { model: string }) => string | false;
};

export async function getAuthContext(): Promise<AuthContext> {
  const context: unknown = await auth.$context;
  return context as AuthContext;
}

export async function getAuthAdapter(): Promise<AuthAdapter> {
  return (await getAuthContext()).adapter;
}

export function newAuthId(model: string, generateId: AuthContext["generateId"]): string {
  return generateId({ model }) || crypto.randomUUID();
}
