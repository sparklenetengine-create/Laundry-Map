import PortalGuard from '../../components/PortalGuard';
import Workspace from '../../components/Workspace';

export default function VendorPortalPage() {
  return <PortalGuard role="VENDOR"><Workspace initialPersona="vendor" /></PortalGuard>;
}
