import * as React from "react";
import { Body, Button, Container, Head, Heading, Html, Link, Text } from "@react-email/components";
import { BrandFooter, BrandHeader } from "./brand";
import { LinkHeadsUp } from "./link-heads-up";
import { referralLink } from "@/lib/membership-referrals";
import type { TemplateEntry } from "./registry";

function FriendReferral({
  firstName,
  referrer,
  unsubscribeUrl,
}: {
  firstName: string;
  referrer: string;
  unsubscribeUrl?: string;
}) {
  return (
    <Html lang="en">
      <Head />
      <Body style={{ fontFamily: "Arial, sans-serif" }}>
        <Container style={{ padding: 24 }}>
          <BrandHeader />
          <Heading>Your JF Effect invitation</Heading>
          <Text>
            Hi {firstName}, {referrer} referred you to JF Effect. You can apply for your own free
            account below.
          </Text>
          <Button
            href={referralLink(referrer)}
            style={{
              backgroundColor: "#ae1733",
              color: "#fff",
              padding: "12px 18px",
              borderRadius: 8,
            }}
          >
            Join JF Effect
          </Button>
          <LinkHeadsUp />
          <Text>
            JF Effect · 800 Vaughan Ave, Unit 404, Selkirk, MB R1A 4R4, Canada
            <br />
            <Link href="mailto:support@jfeffect.com">support@jfeffect.com</Link> ·{" "}
            <Link href={unsubscribeUrl || "mailto:support@jfeffect.com?subject=Unsubscribe"}>
              Unsubscribe
            </Link>
          </Text>
          <BrandFooter />
        </Container>
      </Body>
    </Html>
  );
}

export const template: TemplateEntry = {
  component: FriendReferral,
  subject: "A friend invited you to JF Effect",
  identity: "support",
};
