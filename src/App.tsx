import { Navigate, Route, Routes } from 'react-router-dom';
import { runtimeConfig } from './config/runtime';
import { getPostRegistrationRoute } from './services/runtime';
import { RequirePaired } from './components/routing/RequirePaired';
import { DebugConsole } from './components/debug/DebugConsole';
import { DeviceStatusOverlay, BootSplash } from './components/status';
import { isDeviceReady } from './stores/deviceStore';
import { BluefinMasterFrame } from './layout/BluefinMasterFrame';
import Home from './pages/Home';
import Pairing from './pages/Pairing';
import RuntimeDashboard from './pages/RuntimeDashboard';
import XC4055Display from './pages/display/XC4055Display';
import HD226Display from './pages/display/HD226Display';
import SimulatorLauncher from './simulator/SimulatorLauncher';
import XT2145Simulator from './simulator/XT2145Simulator';
import XC4055Simulator from './simulator/XC4055Simulator';
import HD226Simulator from './simulator/HD226Simulator';
import { useRuntimeStore } from './stores/runtimeStore';
import perform6Logo from './assets/Perform6-approved-logo.svg';

function RootRedirect() {
  if (runtimeConfig.isSimulator) {
    return <Navigate to="/simulator" replace />;
  }
  // Unpaired BrightSign players always land on LCD pairing screen.
  if (!isDeviceReady()) {
    return <Navigate to="/pairing" replace />;
  }
  return <Navigate to={getPostRegistrationRoute(runtimeConfig.hardwareProfile)} replace />;
}

function Paired({ children }: { children: React.ReactNode }) {
  if (runtimeConfig.isSimulator) {
    return <>{children}</>;
  }
  return <RequirePaired redirectTo="/pairing">{children}</RequirePaired>;
}

function DeviceCanvas({ children }: { children: React.ReactNode }) {
  return <BluefinMasterFrame>{children}</BluefinMasterFrame>;
}

function TouchPlayback() {
  const restricted = useRuntimeStore((state) => state.playbackRestricted);
  if (!restricted) return <Home />;
  return (
    <main className="flex h-full w-full items-center justify-center bg-black">
      <img src={perform6Logo} alt="Perform6" className="h-auto w-[min(44vw,1680px)]" />
    </main>
  );
}

export default function App() {
  const content = (
    <>
      <BootSplash />
      <DeviceStatusOverlay />
      <Routes>
        <Route path="/" element={<RootRedirect />} />
        <Route
          path="/pairing"
          element={
            runtimeConfig.isSimulator ? (
              <DeviceCanvas>
                <Pairing />
              </DeviceCanvas>
            ) : (
              <Pairing />
            )
          }
        />
        <Route path="/dashboard" element={<RuntimeDashboard />} />

        {/* Production BrightSign display surfaces (also reachable in sim for smoke tests) */}
        <Route
          path="/display/xc4055"
          element={
            <Paired>
              <XC4055Display />
            </Paired>
          }
        />
        <Route
          path="/display/hd226"
          element={
            <Paired>
              <HD226Display />
            </Paired>
          }
        />

        {runtimeConfig.isSimulator && (
          <>
            <Route path="/simulator" element={<SimulatorLauncher />} />
            <Route
              path="/simulator/xt2145"
              element={
                <RequirePaired redirectTo="/pairing">
                  <XT2145Simulator />
                </RequirePaired>
              }
            />
            <Route
              path="/simulator/xc4055"
              element={
                <RequirePaired redirectTo="/pairing">
                  <XC4055Simulator />
                </RequirePaired>
              }
            />
            <Route
              path="/simulator/hd226/:member"
              element={
                <RequirePaired redirectTo="/pairing">
                  <HD226Simulator />
                </RequirePaired>
              }
            />
          </>
        )}

        <Route
          path="/touch"
          element={
            runtimeConfig.isSimulator ? (
              <Home />
            ) : (
              <RequirePaired redirectTo="/pairing">
                {/* XT HDMI-1 stays native 1920×1080; HDMI-2 is independent 4K native video. */}
                <TouchPlayback />
              </RequirePaired>
            )
          }
        />

        <Route path="/home" element={<Navigate to="/touch" replace />} />
        {/* Unknown paths → profile home (helps file:// / hash recovery) */}
        <Route path="*" element={<RootRedirect />} />
      </Routes>
    </>
  );

  if (runtimeConfig.isSimulator) {
    return (
      <>
        {content}
        <DebugConsole />
      </>
    );
  }

  return <DeviceCanvas>{content}</DeviceCanvas>;
}
