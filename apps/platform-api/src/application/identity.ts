export type AccountScope = 'read' | 'install' | 'publish'
export type Principal = { type: 'account'; id: string; scopes: AccountScope[] } | { type: 'device'; id: string }
export type Authenticate = (token: string) => Principal | null
