import PortalGuard from '../../components/PortalGuard';
import Workspace from '../../components/Workspace';

export default function CourierPortalPage() {
  return <PortalGuard role="COURIER"><Workspace initialPersona="courier" /></PortalGuard>;
}
