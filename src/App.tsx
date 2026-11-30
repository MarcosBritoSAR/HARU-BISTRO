import { ConfirmHost, Toaster } from './components/ui'
import { matchPath, useLocation } from './lib/router'
import { AdminApp } from './admin/AdminApp'
import { Account } from './shop/Account'
import { Checkout } from './shop/Checkout'
import { Storefront } from './shop/Storefront'
import { Tracking } from './shop/Tracking'

function Routes() {
  const { path } = useLocation()
  if (path === '/admin' || path.startsWith('/admin/')) return <AdminApp />
  const tracking = matchPath('/pedido/:token', path)
  if (tracking) return <Tracking token={tracking.token} />
  if (path === '/checkout') return <Checkout />
  if (path === '/conta') return <Account />
  return <Storefront />
}

export default function App() {
  return (
    <>
      <Routes />
      <Toaster />
      <ConfirmHost />
    </>
  )
}
