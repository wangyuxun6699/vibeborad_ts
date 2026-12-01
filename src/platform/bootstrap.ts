import { createStorefrontHttp } from './adapters/storefrontHttp.ts'

export const storefront = createStorefrontHttp((input, init) => fetch(input, init), import.meta.env.BASE_URL)
