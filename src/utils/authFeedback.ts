export function getEmailVerificationNotice(fromSuccessfulVerification: boolean, urlHint: string | null): string {
  if (fromSuccessfulVerification) {
    return 'Email adresa je uspešno potvrđena. Možete se prijaviti.';
  }

  if (urlHint === '1') {
    return 'Vratili ste se na prijavu. Ako ste otvorili verifikacioni link, pokušajte da se prijavite.';
  }

  return '';
}
