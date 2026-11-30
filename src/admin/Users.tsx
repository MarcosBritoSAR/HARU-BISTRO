import { Pencil, Plus } from 'lucide-react'
import { useState } from 'react'
import { ROLE_LABEL, ROLES, type Role } from '../../shared/domain'
import { Button, ErrorBlock, Field, Input, Modal, Select, Spinner, Toggle, toast, toastError, useAsync } from '../components/ui'
import { api } from '../lib/api'
import { dateTime } from '../lib/format'
import { PageHeader } from './shared'

type User = { id: number; name: string; email: string; phone: string | null; role: Role; active: number; lastLoginAt: string | null }

export function UsersPage() {
  const { data, error, reload } = useAsync(() => api<User[]>('/v1/admin/users'))
  const [editing, setEditing] = useState<User | 'new' | null>(null)
  if (error) return <ErrorBlock error={error} onRetry={reload} />
  if (!data) return <Spinner />
  return (
    <div>
      <PageHeader title="Usuários" subtitle="Desativar um usuário ou trocar a senha encerra as sessões dele imediatamente." actions={<Button onClick={() => setEditing('new')}><Plus size={16} /> Novo usuário</Button>} />
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Nome</th><th>E-mail</th><th>Perfil</th><th>Status</th><th>Último acesso</th><th></th></tr></thead>
          <tbody>
            {data.map((u) => (
              <tr key={u.id} className={u.active ? '' : 'muted'}>
                <td><strong>{u.name}</strong></td>
                <td>{u.email}</td>
                <td>{ROLE_LABEL[u.role]}</td>
                <td>{u.active ? <span className="badge ok">Ativo</span> : <span className="badge">Desativado</span>}</td>
                <td>{u.lastLoginAt ? dateTime(u.lastLoginAt) : 'Nunca'}</td>
                <td><Button size="sm" variant="secondary" onClick={() => setEditing(u)}><Pencil size={14} /> Editar</Button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <RoleMatrix />
      {editing && <UserForm user={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={() => reload(true)} />}
    </div>
  )
}

function UserForm({ user, onClose, onSaved }: { user: User | null; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ name: user?.name ?? '', email: user?.email ?? '', phone: user?.phone ?? '', role: user?.role ?? ('ATTENDANT' as Role), active: user ? !!user.active : true, password: '' })
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    try {
      if (user) await api(`/v1/admin/users/${user.id}`, { method: 'PATCH', body: { name: f.name, phone: f.phone || null, role: f.role, active: f.active, ...(f.password ? { password: f.password } : {}) } })
      else await api('/v1/admin/users', { body: { name: f.name, email: f.email, phone: f.phone || null, role: f.role, password: f.password } })
      toast('Usuário salvo.')
      onSaved()
      onClose()
    } catch (e) {
      toastError(e)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal title={user ? `Editar ${user.name}` : 'Novo usuário'} onClose={onClose} footer={<Button loading={busy} onClick={save} disabled={!f.name || (!user && (!f.email || f.password.length < 8))}>Salvar</Button>}>
      <Field label="Nome"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
      <div className="grid-2">
        <Field label="E-mail (login)"><Input type="email" value={f.email} disabled={!!user} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
        <Field label="Telefone"><Input value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
      </div>
      <Field label="Perfil">
        <Select value={f.role} onChange={(e) => setF({ ...f, role: e.target.value as Role })}>
          {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
        </Select>
      </Field>
      <Field label={user ? 'Nova senha (deixe vazio para manter)' : 'Senha inicial (mín. 8 caracteres)'}>
        <Input type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} autoComplete="new-password" />
      </Field>
      {user && <Toggle checked={f.active} onChange={(v) => setF({ ...f, active: v })} label="Ativo" />}
    </Modal>
  )
}

function RoleMatrix() {
  const rows: [string, string[]][] = [
    ['Ver e operar a fila de pedidos', ['ADMIN', 'MANAGER', 'ATTENDANT', 'KITCHEN', 'EXPEDITION', 'COURIER']],
    ['Aceitar/recusar pedidos', ['ADMIN', 'MANAGER', 'ATTENDANT', 'KITCHEN*']],
    ['Produção (preparo/pronto)', ['ADMIN', 'MANAGER', 'KITCHEN', 'EXPEDITION']],
    ['Despachar e concluir entrega', ['ADMIN', 'MANAGER', 'EXPEDITION', 'COURIER']],
    ['Cancelar (atendente: antes do preparo e sem pagamento online)', ['ADMIN', 'MANAGER', 'ATTENDANT']],
    ['Cardápio, estoque, cupons, configurações', ['ADMIN', 'MANAGER']],
    ['Relatórios financeiros e auditoria', ['ADMIN', 'MANAGER']],
    ['Usuários e integrações', ['ADMIN']],
  ]
  return (
    <details className="definitions mt-lg">
      <summary>Matriz de permissões por perfil</summary>
      <table className="table compact">
        <thead><tr><th>Ação</th>{ROLES.map((r) => <th key={r}>{ROLE_LABEL[r]}</th>)}</tr></thead>
        <tbody>
          {rows.map(([label, roles]) => (
            <tr key={label}><td>{label}</td>{ROLES.map((r) => <td key={r} className="center">{roles.includes(r) ? 'Sim' : roles.includes(`${r}*`) ? 'Se ativado' : '—'}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </details>
  )
}
