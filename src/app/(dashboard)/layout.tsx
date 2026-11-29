import { DashboardShell } from '@/components/DashboardShell'
import { QuickNotes } from '@/components/ui/QuickNotes'
import { OwnerOnly } from '@/components/team/OwnerOnly'

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  return (
    <DashboardShell>
      {children}
      <OwnerOnly><QuickNotes /></OwnerOnly>
    </DashboardShell>
  )
}
