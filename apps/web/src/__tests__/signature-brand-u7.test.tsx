/**
 * NAP-U7 — la tarjeta de firma muestra la marca Somos Panas, sin FIESTAPAY.
 * Sin red: render directo del medallón.
 */
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { CrestMedallion } from '../components/invite/SignatureInvitationCard';

afterEach(() => {
  cleanup();
});

describe('marca visible de la tarjeta de firma (NAP-U7)', () => {
  it('el sello festivo dice SOMOS PANAS en español e inglés', () => {
    const { unmount } = render(<CrestMedallion style="festiva" locale="es" />);
    expect(screen.getByText('CELEBRACIÓN ESPECIAL · SOMOS PANAS')).toBeInTheDocument();
    expect(screen.queryByText(/FIESTAPAY/)).toBeNull();
    unmount();
    cleanup();
    render(<CrestMedallion style="festiva" locale="en" />);
    expect(screen.getByText('FESTIVE CELEBRATION · SOMOS PANAS')).toBeInTheDocument();
    expect(screen.queryByText(/FIESTAPAY/)).toBeNull();
  });
});
