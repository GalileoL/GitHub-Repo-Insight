import { createBrowserRouter, type RouteObject } from 'react-router-dom';
import { lazy, Suspense } from 'react';
import MainLayout from '../layouts/MainLayout';
import RouteErrorPage from '../pages/RouteErrorPage';

const HomePage = lazy(() => import('../pages/HomePage'));
const DashboardPage = lazy(() => import('../pages/DashboardPage'));
const AnalyzePage = lazy(() => import('../pages/AnalyzePage'));
const AuthCallback = lazy(() => import('../pages/AuthCallback'));
const SharePage = lazy(() => import('../pages/SharePage'));
const NotFoundPage = lazy(() => import('../pages/NotFoundPage'));

const fallback = <div className="min-h-[60vh]" role="status" aria-label="Loading" />;

export const routes: RouteObject[] = [
  {
    element: <MainLayout />,
    errorElement: <RouteErrorPage />,
    children: [
      {
        path: '/',
        element: <Suspense fallback={fallback}><HomePage /></Suspense>,
      },
      {
        path: '/repo/:owner/:repo',
        element: <Suspense fallback={fallback}><DashboardPage /></Suspense>,
      },
      {
        path: '/repo/:owner/:repo/analyze',
        element: <Suspense fallback={fallback}><AnalyzePage /></Suspense>,
      },
      {
        path: '/auth/callback',
        element: <Suspense fallback={fallback}><AuthCallback /></Suspense>,
      },
      {
        path: '/share/:id',
        element: <Suspense fallback={fallback}><SharePage /></Suspense>,
      },
      {
        path: '*',
        element: <Suspense fallback={fallback}><NotFoundPage /></Suspense>,
      },
    ],
  },
];

export const router = createBrowserRouter(routes);
