export type AccountScope = 'read' | 'install'
export type Principal = { type: 'account'; id: string; scopes: AccountScope[] } | { type: 'device'; id: string }
export type Authenticate = (token: string) => Principal | null
