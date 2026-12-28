import React from "react";
import ReactDOM from "react-dom/client";
import { RouterProvider } from "react-router-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import { ReactQueryDevtools } from "@tanstack/react-query-devtools";
import { queryClient } from "./lib/queryClient.js";
import { router } from "./router.js";
import { Toaster } from "./components/ui/toaster.js";
import "./lib/i18n.js";
import "./index.css";

const apiUrl = (import.meta.env.VITE_API_URL as string | undefined) ?? "";
if (apiUrl.includes("api-dev") || window.location.hostname.includes("-dev")) {
  document.documentElement.setAttribute("data-env", "dev");
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
      <Toaster />
      <ReactQueryDevtools initialIsOpen={false} />
    </QueryClientProvider>
  </React.StrictMode>,
);
