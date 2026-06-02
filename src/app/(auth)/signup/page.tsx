"use client";

import { useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MessageSquare, CheckCircle, Zap, Shield, BarChart3 } from "lucide-react";

const features = [
  { icon: MessageSquare, text: "Unified WhatsApp inbox" },
  { icon: Zap, text: "Smart automations & flows" },
  { icon: BarChart3, text: "Campaign analytics" },
  { icon: Shield, text: "Secure & self-hostable" },
];

export default function SignupPage() {
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);
  const supabase = createClient();

  const handleSignup = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (password !== confirmPassword) {
      setError("Passwords do not match");
      return;
    }
    if (password.length < 6) {
      setError("Password must be at least 6 characters");
      return;
    }

    setLoading(true);

    const { error } = await supabase.auth.signUp({
      email,
      password,
      options: { data: { full_name: fullName } },
    });

    if (error) {
      setError(error.message);
      setLoading(false);
      return;
    }

    setSuccess(true);
    setLoading(false);
  };

  if (success) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background px-4">
        <div className="w-full max-w-md text-center">
          <div className="mb-6 flex justify-center">
            <div className="flex h-16 w-16 items-center justify-center rounded-2xl"
              style={{ background: "linear-gradient(135deg, oklch(0.62 0.16 162), oklch(0.60 0.20 200))" }}>
              <CheckCircle className="h-8 w-8 text-white" />
            </div>
          </div>
          <h2 className="text-2xl font-bold text-white mb-3">Check your email</h2>
          <p className="text-muted-foreground mb-8 leading-relaxed">
            We&apos;ve sent a confirmation link to{" "}
            <span className="text-white font-medium">{email}</span>.
            Click the link to verify your account.
          </p>
          <Link href="/login">
            <Button variant="outline" className="w-full h-11 border-border text-slate-300 hover:bg-secondary hover:text-white">
              Back to sign in
            </Button>
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen bg-background">
      {/* Left branding panel */}
      <div className="hidden lg:flex lg:w-1/2 relative flex-col items-center justify-center p-12 overflow-hidden">
        <div className="absolute top-1/4 left-1/4 w-96 h-96 rounded-full opacity-20 blur-3xl"
          style={{ background: "radial-gradient(circle, oklch(0.60 0.22 280), transparent)" }} />
        <div className="absolute bottom-1/4 right-1/4 w-64 h-64 rounded-full opacity-15 blur-3xl"
          style={{ background: "radial-gradient(circle, oklch(0.60 0.20 200), transparent)" }} />

        <div className="relative z-10 max-w-sm text-center">
          <div className="mb-8 flex justify-center">
            <div className="flex h-16 w-16 items-center justify-center rounded-2xl glow-primary"
              style={{ background: "linear-gradient(135deg, oklch(0.60 0.22 280), oklch(0.60 0.20 200))" }}>
              <MessageSquare className="h-8 w-8 text-white" />
            </div>
          </div>
          <h1 className="text-4xl font-bold text-white mb-3">
            <span className="gradient-text">WEE API</span>
          </h1>
          <p className="text-muted-foreground text-lg mb-10 leading-relaxed">
            Your all-in-one WhatsApp Business platform for modern teams.
          </p>
          <div className="space-y-4 text-left">
            {features.map((f) => (
              <div key={f.text} className="flex items-center gap-3">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/15 border border-primary/20">
                  <f.icon className="h-4 w-4 text-primary" />
                </div>
                <span className="text-sm text-slate-300">{f.text}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Right form panel */}
      <div className="flex flex-1 flex-col items-center justify-center px-6 py-12">
        <div className="lg:hidden mb-8 flex flex-col items-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl glow-primary"
            style={{ background: "linear-gradient(135deg, oklch(0.60 0.22 280), oklch(0.60 0.20 200))" }}>
            <MessageSquare className="h-6 w-6 text-white" />
          </div>
          <span className="text-xl font-bold gradient-text">WEE API</span>
        </div>

        <div className="w-full max-w-sm">
          <div className="mb-8">
            <h2 className="text-2xl font-bold text-white">Create account</h2>
            <p className="mt-1 text-sm text-muted-foreground">Get started with WEE API for free</p>
          </div>

          <form onSubmit={handleSignup} className="space-y-4">
            {error && (
              <div className="rounded-xl border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-400 flex items-center gap-2">
                <span className="h-1.5 w-1.5 rounded-full bg-red-400 shrink-0" />
                {error}
              </div>
            )}

            <div className="space-y-2">
              <Label htmlFor="fullName" className="text-sm font-medium text-slate-300">Full name</Label>
              <Input id="fullName" type="text" placeholder="John Doe" value={fullName}
                onChange={(e) => setFullName(e.target.value)} required
                className="h-11 border-border bg-input text-white placeholder:text-muted-foreground focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/20 transition-all" />
            </div>

            <div className="space-y-2">
              <Label htmlFor="email" className="text-sm font-medium text-slate-300">Email address</Label>
              <Input id="email" type="email" placeholder="you@example.com" value={email}
                onChange={(e) => setEmail(e.target.value)} required
                className="h-11 border-border bg-input text-white placeholder:text-muted-foreground focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/20 transition-all" />
            </div>

            <div className="space-y-2">
              <Label htmlFor="password" className="text-sm font-medium text-slate-300">Password</Label>
              <Input id="password" type="password" placeholder="At least 6 characters" value={password}
                onChange={(e) => setPassword(e.target.value)} required
                className="h-11 border-border bg-input text-white placeholder:text-muted-foreground focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/20 transition-all" />
            </div>

            <div className="space-y-2">
              <Label htmlFor="confirmPassword" className="text-sm font-medium text-slate-300">Confirm password</Label>
              <Input id="confirmPassword" type="password" placeholder="Repeat your password" value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)} required
                className="h-11 border-border bg-input text-white placeholder:text-muted-foreground focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/20 transition-all" />
            </div>

            <Button type="submit" disabled={loading}
              className="mt-2 h-11 w-full font-semibold text-sm transition-all glow-primary disabled:opacity-50 disabled:shadow-none"
              style={{ background: loading ? undefined : "linear-gradient(135deg, oklch(0.60 0.22 280), oklch(0.58 0.20 254))" }}
            >
              {loading ? (
                <span className="flex items-center gap-2">
                  <span className="h-4 w-4 rounded-full border-2 border-white/30 border-t-white animate-spin" />
                  Creating account...
                </span>
              ) : "Create account"}
            </Button>
          </form>

          <p className="mt-6 text-center text-sm text-muted-foreground">
            Already have an account?{" "}
            <Link href="/login" className="text-primary hover:text-primary/80 font-medium transition-colors">
              Sign in
            </Link>
          </p>
        </div>
      </div>
    </div>
  );
}
