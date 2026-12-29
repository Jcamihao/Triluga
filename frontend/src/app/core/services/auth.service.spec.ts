import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { fakeAsync, TestBed, tick } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AuthService } from './auth.service';

describe('AuthService.restoreSession (corrida de refresh entre abas)', () => {
  let service: AuthService;
  let http: HttpTestingController;
  const unauthorized = { status: 401, statusText: 'Unauthorized' };
  const refresh = () =>
    http.expectOne((req) => req.url.endsWith('/auth/refresh'));

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    });
    service = TestBed.inject(AuthService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    service.clearSession();
    http.verify();
  });

  it('tenta de novo uma vez após 401 e mantém a sessão', fakeAsync(() => {
    let result: boolean | undefined;
    service.restoreSession(true).subscribe((value) => (result = value));

    refresh().flush(null, unauthorized);
    tick(1200);
    refresh().flush({
      accessToken: 'a.b.c',
      user: { id: 'u1', email: 'ana@example.com', role: 'USER' },
    });

    expect(result).toBeTrue();
  }));

  it('desiste depois do segundo 401', fakeAsync(() => {
    let result: boolean | undefined;
    service.restoreSession(true).subscribe((value) => (result = value));

    refresh().flush(null, unauthorized);
    tick(1200);
    refresh().flush(null, unauthorized);
    tick(5000);

    expect(result).toBeFalse();
  }));

  it('não tenta de novo em erro que não é 401', fakeAsync(() => {
    let result: boolean | undefined;
    service.restoreSession(true).subscribe((value) => (result = value));

    refresh().flush(null, { status: 500, statusText: 'Erro' });
    tick(5000);

    expect(result).toBeFalse();
  }));
});
