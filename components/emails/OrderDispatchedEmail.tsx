import * as React from 'react';
import { Html, Body, Container, Section, Text, Heading, Hr, Img, Button } from '@react-email/components';

interface DispatchEmailProps {
  order: any;                 // full Supabase order object
  carrierLabel?: string;      // "Delhivery" | "Blue Dart" | ""
  awb?: string | null;        // tracking number, if any
  trackingUrl?: string | null;
}

// Proactive "your order is on its way" email. Degrades gracefully: if there's no
// AWB / tracking link yet, it still confirms dispatch without a broken button.
export default function OrderDispatchedEmail({ order, carrierLabel, awb, trackingUrl }: DispatchEmailProps) {
  const { display_id = 'your order', full_name = 'Customer', shipping_address = {} } = order || {};
  const city = shipping_address?.city || '';

  return (
    <Html>
      <Body style={main}>
        <Container style={container}>
          <Section style={{ textAlign: 'center', padding: '20px 0' }}>
            <Img src="https://rigbuilders.in/icons/navbar/logo.png" width="150" alt="Rig Builders" style={{ margin: '0 auto' }} />
          </Section>

          <Heading style={h1}>Your order is on its way! 🚚</Heading>
          <Text style={text}>
            Hi {full_name},<br />
            Good news — your Rig Builders order <strong>{display_id}</strong> has been dispatched
            {city ? <> and is headed to {city}</> : null}.
          </Text>

          <Section style={infoBox}>
            <Text style={infoText}><strong>Order ID:</strong> {display_id}</Text>
            {carrierLabel ? <Text style={infoText}><strong>Carrier:</strong> {carrierLabel}</Text> : null}
            {awb ? <Text style={infoText}><strong>Tracking No:</strong> {awb}</Text> : null}
          </Section>

          {trackingUrl ? (
            <Section style={{ textAlign: 'center', padding: '8px 0 4px' }}>
              <Button href={trackingUrl} style={btn}>Track your shipment</Button>
              <Text style={small}>Tracking can take a few hours to go live after pickup.</Text>
            </Section>
          ) : (
            <Text style={small}>
              We’ll share your tracking number as soon as the courier assigns it.
            </Text>
          )}

          <Hr style={hr} />
          <Text style={small}>
            Questions about your delivery? Just reply to this email or message us on WhatsApp — we’re happy to help.
          </Text>
          <Text style={{ ...small, textAlign: 'center', color: '#888' }}>
            Rig Builders · Commissioned, not assembled.
          </Text>
        </Container>
      </Body>
    </Html>
  );
}

const main: React.CSSProperties = { backgroundColor: '#f4f4f5', fontFamily: 'Helvetica, Arial, sans-serif' };
const container: React.CSSProperties = { backgroundColor: '#ffffff', margin: '0 auto', padding: '24px', maxWidth: '520px', borderRadius: '12px' };
const h1: React.CSSProperties = { color: '#111', fontSize: '22px', fontWeight: 'bold', textAlign: 'center', margin: '8px 0 12px' };
const text: React.CSSProperties = { color: '#333', fontSize: '15px', lineHeight: '1.6', textAlign: 'center' };
const infoBox: React.CSSProperties = { backgroundColor: '#f8f8f8', borderRadius: '10px', padding: '14px 18px', margin: '16px 0' };
const infoText: React.CSSProperties = { color: '#222', fontSize: '14px', margin: '4px 0' };
const btn: React.CSSProperties = { backgroundColor: '#7c3aed', color: '#fff', padding: '12px 26px', borderRadius: '8px', fontSize: '15px', fontWeight: 'bold', textDecoration: 'none' };
const small: React.CSSProperties = { color: '#666', fontSize: '12px', lineHeight: '1.5', textAlign: 'center', margin: '8px 0' };
const hr: React.CSSProperties = { borderColor: '#eaeaea', margin: '18px 0' };
