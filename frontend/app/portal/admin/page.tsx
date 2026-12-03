import AdminPortal from '../../ops-admin/AdminPortal';
import PortalGuard from '../../components/PortalGuard';

export default function OperationsPortalPage() {
  return <PortalGuard role="ADMIN"><AdminPortal /></PortalGuard>;
}
