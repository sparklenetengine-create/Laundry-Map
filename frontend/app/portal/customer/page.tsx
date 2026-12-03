import PortalGuard from '../../components/PortalGuard';
import Workspace from '../../components/Workspace';

export default function CustomerPortalPage() {
  return <PortalGuard role="CUSTOMER"><Workspace initialPersona="customer" /></PortalGuard>;
}
