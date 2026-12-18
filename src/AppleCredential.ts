import * as core from '@actions/core';
import * as exec from '@actions/exec';
import * as uuid from 'uuid';
import * as fs from 'fs';
import { basename, dirname, join } from 'node:path';

const security = '/usr/bin/security';
const temp = process.env['RUNNER_TEMP'] || '.';
const appStoreConnectKeyDir = `${process.env.HOME}/.appstoreconnect/private_keys`;
// Apple's public "Developer ID Certification Authority" G2 intermediate, valid until 2031-09-17, from
// https://www.apple.com/certificateauthority/DeveloperIDG2CA.cer
// SHA-256 F1:6C:D3:C5:4C:7F:83:CE:A4:BF:1A:3E:6A:08:19:C8:AA:A8:E4:A1:52:8F:D1:44:71:5F:35:06:43:D2:DF:3A
const developerIdG2Intermediate = [
    'MIIEPjCCAyagAwIBAgIUf7QAP82XSXrLg02SpIp4c8KEXUMwDQYJKoZIhvcNAQELBQAwYjELMAkGA1UEBhMCVVMxEzARBgNVBAoTCkFwcGxl',
    'IEluYy4xJjAkBgNVBAsTHUFwcGxlIENlcnRpZmljYXRpb24gQXV0aG9yaXR5MRYwFAYDVQQDEw1BcHBsZSBSb290IENBMB4XDTIxMDkyMjE4',
    'NTUxMFoXDTMxMDkxNzAwMDAwMFowXjEtMCsGA1UEAwwkRGV2ZWxvcGVyIElEIENlcnRpZmljYXRpb24gQXV0aG9yaXR5MQswCQYDVQQLDAJH',
    'MjETMBEGA1UECgwKQXBwbGUgSW5jLjELMAkGA1UEBhMCVVMwggEiMA0GCSqGSIb3DQEBAQUAA4IBDwAwggEKAoIBAQDTLJVoIVSRir9lccIY',
    'TvbNDeGRKHXXA7qVH9MSmVJE3oBGZ/wpiwCFiIowh01Mbkq0x+UC49djTKrM6uzbQi+RfSXpX6RLKlRvF6wwnykoNKR/j+V4410jKiFG0InD',
    'X/hql51xGxiosgzJAwo1sgKnLfWz3BuDxSchQHKm5zd2Mee7Br90svZwrEysLc3JXkWLz/sI5mLVQJW1N1zMGw7h79yl5Y3JULdAnwojJUVA',
    'j5Rne+CU6jnTeKU00cLL4DN/LrYsw+Um1SXOqo0qd/yeFJaX4PVfLvLop3GnO6OZTHoio03vcBHV1oaBgvFnM5MzWkCxksSqc5YdxFz/4es3',
    'AgMBAAGjge8wgewwEgYDVR0TAQH/BAgwBgEB/wIBADAfBgNVHSMEGDAWgBQr0GlHlHYJ/vRrjS5ApvdHTX8IXjBEBggrBgEFBQcBAQQ4MDYw',
    'NAYIKwYBBQUHMAGGKGh0dHA6Ly9vY3NwLmFwcGxlLmNvbS9vY3NwMDMtYXBwbGVyb290Y2EwLgYDVR0fBCcwJTAjoCGgH4YdaHR0cDovL2Ny',
    'bC5hcHBsZS5jb20vcm9vdC5jcmwwHQYDVR0OBBYEFPg6DGkRduDtrNHrpln6N9XEVbAeMA4GA1UdDwEB/wQEAwIBBjAQBgoqhkiG92NkBgIG',
    'BAIFADANBgkqhkiG9w0BAQsFAAOCAQEAwf1DClm/8bG3QxBa1hgyMBRWJuERSGMraXKXSB+OW8peJhX7dCOAM1QzGaEihlrYuEtpqqfOlpbC',
    'Csc1atBvzoppg2JtSjn1/oNN16LUiB/tiMAP+PkzHrQQt8JcETdENwSwpESdjGgNe30dfsy1k/DWbz0VeoCldNPhj33SiOgxp5jFH9/iglmu',
    'gIFgRhbsnrmKQKobKuFhhgqMcA/ZSizsTKIFEdZ5jKVjJSEjAm+TW1pXoddFbd/M93+fX9vH7WSnb0Qvb009eHgKVrQ71zrIK2Wik+rbWOqO',
    '1LnEwDD8MhpNupIMJDmYgjqgmd7n5OS8DryFr1qrXND828wQww=='
].join('');

export class AppleCredential {
    constructor(
        tempPassPhrase: string,
        keychainPath: string,
        appStoreConnectKeyId: string,
        appStoreConnectIssuerId: string,
        appStoreConnectKeyPath?: string,
        appStoreConnectKey?: string,
        teamId?: string,
        manualSigningIdentity?: string,
        manualProvisioningProfileUUID?: string
    ) {
        this.tempPassPhrase = tempPassPhrase;
        this.keychainPath = keychainPath;
        this.appStoreConnectKeyId = appStoreConnectKeyId;
        this.appStoreConnectIssuerId = appStoreConnectIssuerId;
        this.appStoreConnectKeyPath = appStoreConnectKeyPath;
        this.appStoreConnectKey = appStoreConnectKey;
        this.teamId = teamId;
        this.manualSigningIdentity = manualSigningIdentity;
        this.manualProvisioningProfileUUID = manualProvisioningProfileUUID;
    }
    tempPassPhrase: string;
    keychainPath: string;
    appStoreConnectKeyId: string;
    appStoreConnectIssuerId: string;
    appStoreConnectKeyPath?: string;
    appStoreConnectKey?: string;
    teamId?: string;
    manualSigningIdentity?: string;
    manualProvisioningProfileUUID?: string;
    bearerToken?: string;
    ascPublicId?: string;
}

// https://docs.github.com/en/actions/use-cases-and-examples/deploying/installing-an-apple-certificate-on-macos-runners-for-xcode-development#add-a-step-to-your-workflow
export async function ImportCredentials(): Promise<AppleCredential> {
    try {
        core.startGroup('Importing credentials...');
        const tempCredential = uuid.v4();
        core.setSecret(tempCredential);
        const authenticationKeyID = core.getInput('app-store-connect-key-id', { required: true }).trim();
        core.saveState('authenticationKeyID', authenticationKeyID);
        const authenticationKeyIssuerID = core.getInput('app-store-connect-issuer-id', { required: true }).trim();
        core.saveState('authenticationKeyIssuerID', authenticationKeyIssuerID);
        const appStoreConnectKeyBase64 = core.getInput('app-store-connect-key', { required: true }).trim();
        await fs.promises.mkdir(appStoreConnectKeyDir, { recursive: true });
        const appStoreConnectKeyPath = `${appStoreConnectKeyDir}/AuthKey_${authenticationKeyID}.p8`;
        const appStoreConnectKey = Buffer.from(appStoreConnectKeyBase64, 'base64').toString('utf8');
        core.setSecret(appStoreConnectKey);
        await fs.promises.writeFile(appStoreConnectKeyPath, appStoreConnectKey, 'utf8');
        // Runner workflows can override TMPDIR and RUNNER_TEMP to use external storage.
        const { stdout } = await exec.getExecOutput('/usr/bin/getconf', ['DARWIN_USER_TEMP_DIR'], { silent: true });
        const keychainDirectory = stdout.trim();
        if (!keychainDirectory.startsWith('/')) {
            throw new Error('macOS did not return an absolute temporary directory');
        }
        const keychainPath = join(keychainDirectory, tempCredential + '.keychain-db');
        core.saveState('keychainPath', keychainPath);
        // saved before the temporary keychain exists, so the post step can put the search list back
        core.saveState('keychainSearchList', JSON.stringify(await getKeychainSearchList()));
        await exec.exec(security, ['create-keychain', '-p', tempCredential, keychainPath]);
        await exec.exec(security, ['set-keychain-settings', '-lut', '21600', keychainPath]);
        await unlockTemporaryKeychain(keychainPath, tempCredential);
        let manualSigningIdentity = core.getInput('manual-signing-identity') || core.getInput('signing-identity');
        let certificateUUID: string | undefined;
        let teamId = core.getInput('team-id');
        const manualSigningCertificateBase64 = core.getInput('manual-signing-certificate') || core.getInput('certificate');
        let installedCertificates: boolean = false;
        if (manualSigningCertificateBase64) {
            const manualSigningCertificatePassword = core.getInput('manual-signing-certificate-password') || core.getInput('certificate-password');
            if (!manualSigningCertificatePassword) {
                throw new Error('manual-signing-certificate-password is required when manual-signing-certificate is provided!');
            }
            core.info('Importing manual signing certificate...');
            await importCertificate(
                keychainPath,
                tempCredential,
                manualSigningCertificateBase64.trim(),
                manualSigningCertificatePassword.trim());
            installedCertificates = true;
            if (!manualSigningIdentity) {
                let output = '';
                core.info(`[command]${security} find-identity -v -p codesigning ${keychainPath}`);
                await exec.exec(security, ['find-identity', '-v', '-p', 'codesigning', keychainPath], {
                    listeners: {
                        stdout: (data: Buffer) => {
                            output += data.toString();
                        }
                    },
                    silent: true
                });
                const match = output.match(/\d\) (?<uuid>\w+) \"(?<signing_identity>[^"]+)\"$/m);
                if (!match) {
                    throw new Error('Failed to match signing identity!');
                }
                certificateUUID = match.groups?.uuid;
                core.setSecret(certificateUUID);
                manualSigningIdentity = match.groups?.signing_identity;
                if (!manualSigningIdentity) {
                    throw new Error('Failed to find signing identity!');
                }
                if (!teamId) {
                    const teamMatch = manualSigningIdentity.match(/(?<team_id>[A-Z0-9]{10})\s/);
                    if (!teamMatch) {
                        throw new Error('Failed to match team id!');
                    }
                    teamId = teamMatch.groups?.team_id;
                    if (!teamId) {
                        throw new Error('Failed to find team id!');
                    }
                    core.setSecret(teamId);
                }
                core.info(output);
            }
        }
        const manualProvisioningProfileBase64 = core.getInput('provisioning-profile');
        let manualProvisioningProfileUUID: string | undefined;
        if (manualProvisioningProfileBase64) {
            core.info('Importing provisioning profile...');
            const provisioningProfileName = core.getInput('provisioning-profile-name', { required: true });
            if (!provisioningProfileName.endsWith('.mobileprovision') &&
                !provisioningProfileName.endsWith('.provisionprofile')) {
                throw new Error('Provisioning profile name must end with .mobileprovision or .provisionprofile');
            }
            const provisioningProfilePath = `${temp}/${provisioningProfileName}`;
            core.saveState('provisioningProfilePath', provisioningProfilePath);
            const provisioningProfile = Buffer.from(manualProvisioningProfileBase64, 'base64').toString('binary');
            await fs.promises.writeFile(provisioningProfilePath, provisioningProfile, 'binary');
            const provisioningProfileContent = await fs.promises.readFile(provisioningProfilePath, 'utf8');
            const uuidMatch = provisioningProfileContent.match(/<key>UUID<\/key>\s*<string>([^<]+)<\/string>/);
            if (uuidMatch) {
                manualProvisioningProfileUUID = uuidMatch[1];
            }
            if (!manualProvisioningProfileUUID) {
                throw new Error('Failed to parse provisioning profile UUID');
            }
        }
        const developerIdApplicationCertificateBase64 = core.getInput('developer-id-application-certificate');
        if (developerIdApplicationCertificateBase64) {
            const developerIdApplicationCertificatePassword = core.getInput('developer-id-application-certificate-password');
            if (!developerIdApplicationCertificatePassword) {
                throw new Error('developer-id-application-certificate-password is required when developer-id-application-certificate is provided!');
            }
            core.info('Importing developer id application certificate...');
            await importCertificate(
                keychainPath,
                tempCredential,
                developerIdApplicationCertificateBase64.trim(),
                developerIdApplicationCertificatePassword.trim());
            installedCertificates = true;
        }
        const developerIdInstallerCertificateBase64 = core.getInput('developer-id-installer-certificate');
        if (developerIdInstallerCertificateBase64) {
            const developerIdInstallerCertificatePassword = core.getInput('developer-id-installer-certificate-password');
            if (!developerIdInstallerCertificatePassword) {
                throw new Error('developer-id-installer-certificate-password is required when developer-id-installer-certificate is provided!');
            }
            core.info('Importing developer id installer certificate...');
            await importCertificate(
                keychainPath,
                tempCredential,
                developerIdInstallerCertificateBase64.trim(),
                developerIdInstallerCertificatePassword.trim());
            installedCertificates = true;
        }
        if (developerIdApplicationCertificateBase64 || developerIdInstallerCertificateBase64) {
            await importDeveloperIdG2Intermediate(keychainPath);
        }
        if (installedCertificates) {
            let output = '';
            core.info(`[command]${security} find-identity -v ${keychainPath}`);
            const exitCode = await exec.exec(security, ['find-identity', '-v', keychainPath], {
                listeners: {
                    stdout: (data: Buffer) => {
                        output += data.toString();
                    }
                },
                silent: true
            });
            if (exitCode !== 0) {
                throw new Error(`Failed to list identities! Exit code: ${exitCode}`);
            }
            const matches = output.matchAll(/\d\) (?<uuid>\w+) \"(?<signing_identity>[^"]+)\"$/gm);
            for (const match of matches) {
                const uuid = match.groups?.uuid;
                const signingIdentity = match.groups?.signing_identity;
                if (uuid && signingIdentity) {
                    core.setSecret(uuid);
                    core.info(`Found identity: ${signingIdentity} (${uuid})`);
                }
            }
        }
        return new AppleCredential(
            tempCredential,
            keychainPath,
            authenticationKeyID,
            authenticationKeyIssuerID,
            appStoreConnectKeyPath,
            appStoreConnectKey,
            teamId,
            manualSigningIdentity,
            manualProvisioningProfileUUID
        );
    } finally {
        core.endGroup();
    }
}

export async function RemoveCredentials(): Promise<void> {
    const provisioningProfilePath = core.getState('provisioningProfilePath');
    if (provisioningProfilePath) {
        core.info('Removing provisioning profile...');
        try {
            await fs.promises.unlink(provisioningProfilePath);
        } catch (error) {
            core.error(`Failed to remove provisioning profile!\n${error.stack}`);
        }
    }
    const keychainPath = core.getState('keychainPath');
    if (keychainPath) {
        core.info('Removing keychain...');
        // a failed delete must not skip removing the key and certificates below
        try {
            await exec.exec(security, ['delete-keychain', keychainPath]);
        } catch (error) {
            core.error(`Failed to remove keychain!\n${error.stack}`);
        }
    } else {
        core.debug('No temporary keychain was created');
    }
    const keychainSearchList = core.getState('keychainSearchList');
    if (keychainPath && keychainSearchList) {
        core.info('Restoring keychain search list...');
        try {
            await restoreKeychainSearchList(keychainPath, JSON.parse(keychainSearchList));
        } catch (error) {
            core.error(`Failed to restore the keychain search list!\n${error.stack}`);
        }
    }
    const authenticationKeyID = core.getState('authenticationKeyID');
    const appStoreConnectKeyPath = `${appStoreConnectKeyDir}/AuthKey_${authenticationKeyID}.p8`;
    const certificateDirectory = await getCertificateDirectory();
    core.info('Removing credentials...');
    try {
        await fs.promises.unlink(appStoreConnectKeyPath);
    } catch (error) {
        core.error(`Failed to remove app store connect key!\n${error.stack}`);
    }
    core.info('Removing certificate directory...');
    try {
        await fs.promises.rm(certificateDirectory, { recursive: true, force: true });
    } catch (error) {
        core.error(`Failed to remove certificate directory!\n${error.stack}`);
    }
}

async function getCertificateDirectory(): Promise<string> {
    const certificateDirectory = `${temp}/certificates`;
    try {
        await fs.promises.access(certificateDirectory, fs.constants.R_OK)
    } catch (error) {
        core.debug(`Creating directory ${certificateDirectory}`);
        await fs.promises.mkdir(certificateDirectory, { recursive: true });
    }
    return certificateDirectory;
}

async function importCertificate(keychainPath: string, tempCredential: string, certificateBase64: string, certificatePassword: string): Promise<void> {
    const certificateDirectory = await getCertificateDirectory();
    const certificatePath = `${certificateDirectory}/${tempCredential}-${uuid.v4()}.p12`;
    const certificate = Buffer.from(certificateBase64, 'base64');
    await fs.promises.writeFile(certificatePath, certificate);
    await exec.exec(security, [
        'import', certificatePath,
        '-k', keychainPath,
        '-P', certificatePassword,
        '-A', '-f', 'pkcs12'
    ]);
    const partitionList = 'apple-tool:,apple:,codesign:';
    if (core.isDebug()) {
        core.info(`[command]${security} set-key-partition-list -S ${partitionList} -s -k ${tempCredential} ${keychainPath}`);
    }
    await exec.exec(security, [
        'set-key-partition-list',
        '-S', partitionList,
        '-s', '-k', tempCredential,
        keychainPath
    ], {
        silent: !core.isDebug()
    });
    await addToKeychainSearchList(keychainPath);
}

async function getKeychainSearchList(): Promise<string[]> {
    const { stdout } = await exec.getExecOutput(security, ['list-keychains', '-d', 'user'], { silent: true });
    // one quoted path per line
    return Array.from(stdout.matchAll(/^\s*"(.+)"\s*$/gm), match => match[1]);
}

async function setKeychainSearchList(keychains: string[]): Promise<void> {
    await exec.exec(security, ['list-keychains', '-d', 'user', '-s', ...keychains]);
}

// macOS can report /var paths as /private/var, so keychains are matched by their unique file name
async function addToKeychainSearchList(keychainPath: string): Promise<void> {
    const others = (await getKeychainSearchList()).filter(entry => basename(entry) !== basename(keychainPath));
    if (!others.some(entry => basename(entry) === 'login.keychain-db')) {
        others.push('login.keychain-db');
    }
    await setKeychainSearchList([keychainPath, ...others]);
}

// puts the original list back, keeping any keychain that another job on this machine added since
async function restoreKeychainSearchList(keychainPath: string, original: string[]): Promise<void> {
    const originalNames = new Set(original.map(entry => basename(entry)));
    const added = (await getKeychainSearchList()).filter(entry =>
        !originalNames.has(basename(entry)) &&
        basename(entry) !== basename(keychainPath) &&
        // login.keychain-db is the only entry this action adds besides its own keychain
        basename(entry) !== 'login.keychain-db');
    // drop temporary keychains of other runs that were deleted in the meantime
    const temporaryDirectory = basename(dirname(keychainPath));
    const restored = [...original, ...added].filter(entry =>
        basename(dirname(entry)) !== temporaryDirectory || fs.existsSync(entry));
    await setKeychainSearchList(restored);
}

// newer Developer ID certificates chain through the G2 intermediate, which some runner images lack,
// so codesign fails with "unable to build chain". Best effort: images that already have it keep working.
async function importDeveloperIdG2Intermediate(keychainPath: string): Promise<void> {
    const certificateDirectory = await getCertificateDirectory();
    const intermediatePath = `${certificateDirectory}/${uuid.v4()}-developer-id-g2.cer`;
    try {
        await fs.promises.writeFile(intermediatePath, Buffer.from(developerIdG2Intermediate, 'base64'));
        let output = '';
        const exitCode = await exec.exec(security, ['add-certificates', '-k', keychainPath, intermediatePath], {
            listeners: {
                stdout: (data: Buffer) => { output += data.toString(); },
                stderr: (data: Buffer) => { output += data.toString(); }
            },
            ignoreReturnCode: true
        });
        if (exitCode !== 0 && !output.includes('already exists')) {
            throw new Error(`security add-certificates exited with code ${exitCode}\n${output}`);
        }
        core.info('Imported the Developer ID Certification Authority G2 intermediate.');
    } catch (error) {
        core.warning(`Failed to import the Developer ID G2 intermediate; signing may fail with "unable to build chain".\n${error}`);
    } finally {
        await fs.promises.rm(intermediatePath, { force: true });
    }
}

async function unlockTemporaryKeychain(keychainPath: string, tempCredential: string): Promise<void> {
    const exitCode = await exec.exec(security, ['unlock-keychain', '-p', tempCredential, keychainPath]);
    if (exitCode !== 0) {
        throw new Error(`Failed to unlock keychain! Exit code: ${exitCode}`);
    }
}