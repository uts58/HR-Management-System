"use client";

import { MenuIcon } from "lucide-react";
import { useState } from "react";

import type { Role } from "@/contracts";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";

import { Brand } from "./brand";
import type { NavFeatures } from "./nav-config";
import { SidebarNav } from "./sidebar-nav";

export function MobileNav({
  role,
  features,
}: {
  role: Role;
  features: NavFeatures;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger
        render={
          <Button
            variant="ghost"
            size="icon-lg"
            className="md:hidden"
            aria-label="Open navigation"
          />
        }
      >
        <MenuIcon />
      </SheetTrigger>
      <SheetContent side="left" className="w-72 bg-sidebar p-0">
        <SheetHeader className="border-b px-4 py-3">
          <SheetTitle render={<div />}>
            <Brand />
          </SheetTitle>
        </SheetHeader>
        <div className="overflow-y-auto px-2 pb-6">
          <SidebarNav
            role={role}
            features={features}
            onNavigate={() => setOpen(false)}
          />
        </div>
      </SheetContent>
    </Sheet>
  );
}
