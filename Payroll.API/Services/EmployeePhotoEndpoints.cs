using Microsoft.AspNetCore.Mvc;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Services;

public static class EmployeePhotoEndpoints
{
    private const int PhotoRequestLimit = DocumentSigningImage.MaximumBytes + 16 * 1024;

    public static void MapEmployeePhotos(this WebApplication app, Func<HttpContext, AuthUser> currentUser,
        Func<HttpContext, bool> canReadDirectory, Func<HttpContext, bool> canManageEmployees)
    {
        app.MapGet("/api/auth/profile/photo/status", async (EmployeeRepository repository, HttpContext context) =>
        {
            var user = currentUser(context);
            if (!CanUseOwnPhoto(user)) return Results.StatusCode(StatusCodes.Status403Forbidden);
            context.Response.Headers.CacheControl = "private, no-store";
            return Results.Ok(new { hasPhoto = await repository.HasAccountPhotoAsync(user, context.RequestAborted) });
        }).WithName("GetAccountPhotoStatus");

        app.MapGet("/api/auth/profile/photo", (EmployeeRepository repository, HttpContext context) =>
        {
            var user = currentUser(context);
            return CanUseOwnPhoto(user)
                ? ReadAsync(context, token => repository.GetAccountPhotoAsync(user, token))
                : Task.FromResult(Results.StatusCode(StatusCodes.Status403Forbidden));
        }).WithName("GetAccountPhoto");

        app.MapMethods("/api/auth/profile/photo", [HttpMethods.Post, HttpMethods.Put],
            (EmployeeRepository repository, [FromForm] IFormFile file, HttpContext context) =>
        {
            var user = currentUser(context);
            return CanUseOwnPhoto(user)
                ? SaveOwnPhotoAsync(repository, file, user, context)
                : Task.FromResult(Results.StatusCode(StatusCodes.Status403Forbidden));
        }).DisableAntiforgery().WithMetadata(new RequestSizeLimitAttribute(PhotoRequestLimit))
            .WithName("SaveAccountPhoto");

        app.MapGet("/api/employees/{employeeId:int}/photo", (EmployeeRepository repository, int employeeId, HttpContext context) =>
            canReadDirectory(context)
                ? ReadAsync(repository, employeeId, currentUser(context).ClientId, false, context)
                : Task.FromResult(Results.StatusCode(StatusCodes.Status403Forbidden)))
            .WithName("GetEmployeePhoto");

        app.MapMethods("/api/employees/{employeeId:int}/photo", [HttpMethods.Post, HttpMethods.Put],
            (EmployeeRepository repository, int employeeId, [FromForm] IFormFile file, HttpContext context) =>
            canManageEmployees(context)
                ? SaveAsync(repository, employeeId, currentUser(context).ClientId, false, file, context.RequestAborted,
                    replace: HttpMethods.IsPut(context.Request.Method))
                : Task.FromResult(Results.StatusCode(StatusCodes.Status403Forbidden)))
            .DisableAntiforgery().WithMetadata(new RequestSizeLimitAttribute(PhotoRequestLimit))
            .WithName("SaveEmployeePhoto");

        app.MapGet("/api/ess/profile/photo", (EmployeeRepository repository, HttpContext context) =>
        {
            var user = currentUser(context);
            return CanUseOwnPhoto(user) && EssProfileEndpoints.CanAccess(user)
                ? ReadAsync(context, token => repository.GetAccountPhotoAsync(user, token))
                : Task.FromResult(Results.StatusCode(StatusCodes.Status403Forbidden));
        }).WithName("GetEssProfilePhoto");

        app.MapMethods("/api/ess/profile/photo", [HttpMethods.Post, HttpMethods.Put],
            (EmployeeRepository repository, [FromForm] IFormFile file, HttpContext context) =>
        {
            var user = currentUser(context);
            return CanUseOwnPhoto(user) && EssProfileEndpoints.CanAccess(user)
                ? SaveOwnPhotoAsync(repository, file, user, context)
                : Task.FromResult(Results.StatusCode(StatusCodes.Status403Forbidden));
        }).DisableAntiforgery().WithMetadata(new RequestSizeLimitAttribute(PhotoRequestLimit))
            .WithName("SaveEssProfilePhoto");

        app.MapGet("/api/employees/{employeeId:int}/reporting-manager/photo", (EmployeeRepository employees,
            CommunicationRepository mail, int employeeId, int clientId, int? managerUserId, int? managerEmployeeId, HttpContext context) =>
            WithReportingManagerAsync(mail, currentUser(context), employeeId, clientId, managerUserId, managerEmployeeId, context,
                manager => ReadAsync(context, token => employees.GetReportingManagerPhotoAsync(manager, token))))
            .WithName("GetReportingManagerPhoto");

        app.MapMethods("/api/employees/{employeeId:int}/reporting-manager/photo", [HttpMethods.Post, HttpMethods.Put], (EmployeeRepository employees,
            CommunicationRepository mail, int employeeId, int clientId, int? managerUserId, int? managerEmployeeId,
            [FromForm] IFormFile file, HttpContext context) =>
        {
            if (!canManageEmployees(context)) return Task.FromResult(Results.StatusCode(StatusCodes.Status403Forbidden));
            var actor = currentUser(context);
            return WithReportingManagerAsync(mail, actor, employeeId, clientId, managerUserId, managerEmployeeId, context,
                manager => SaveAsync(file, context.RequestAborted, (photo, token) => employees.SaveReportingManagerPhotoAsync(
                    actor, employeeId, manager, photo, HttpMethods.IsPut(context.Request.Method), token)));
        }).DisableAntiforgery().WithMetadata(new RequestSizeLimitAttribute(PhotoRequestLimit))
            .WithName("SaveReportingManagerPhoto");
    }

    private static bool CanUseOwnPhoto(AuthUser user) => user.Id > 0 && user.IsActive && !user.MustChangePassword;

    private static Task<IResult> SaveOwnPhotoAsync(EmployeeRepository repository, IFormFile file, AuthUser user, HttpContext context)
    {
        var replace = HttpMethods.IsPut(context.Request.Method);
        return SaveAsync(file, context.RequestAborted, (photo, token) => repository.SaveAccountPhotoAsync(user, photo, replace, token));
    }

    private static async Task<IResult> WithReportingManagerAsync(CommunicationRepository repository, AuthUser actor,
        int employeeId, int clientId, int? managerUserId, int? managerEmployeeId, HttpContext context,
        Func<ReportingManagerMailboxProfile, Task<IResult>> action)
    {
        try
        {
            var manager = await repository.ReportingManagerMailboxProfileAsync(actor, employeeId, clientId, context.RequestAborted);
            if (manager.UserId != managerUserId || manager.EmployeeId != managerEmployeeId) return ManagerChanged();
            return await action(manager);
        }
        catch (UnauthorizedAccessException) { return Results.StatusCode(StatusCodes.Status403Forbidden); }
        catch (KeyNotFoundException) { return Results.NotFound(); }
    }

    private static IResult ManagerChanged() => Results.Conflict(new { error = "The reporting manager changed. Refresh and open the current manager profile." });

    private static Task<IResult> ReadAsync(EmployeeRepository repository, int employeeId, int? clientId, bool activeOnly, HttpContext context) =>
        ReadAsync(context, token => repository.GetEmployeePhotoAsync(employeeId, clientId, activeOnly, token));

    private static async Task<IResult> ReadAsync(HttpContext context, Func<CancellationToken, Task<EmployeePhoto?>> getPhoto)
    {
        context.Response.Headers.CacheControl = "private, no-store";
        context.Response.Headers.XContentTypeOptions = "nosniff";
        try
        {
            var photo = await getPhoto(context.RequestAborted);
            return photo is null ? Results.NotFound() : Results.File(photo.Bytes, photo.ContentType);
        }
        catch (MySqlException error) when (PhotoStorageMissing(error)) { return Results.NotFound(); }
    }

    private static Task<IResult> SaveAsync(EmployeeRepository repository, int employeeId, int? clientId,
        bool activeOnly, IFormFile file, CancellationToken cancellationToken, bool replace = false) => SaveAsync(file, cancellationToken,
            (photo, token) => repository.SaveEmployeePhotoAsync(employeeId, clientId, activeOnly, photo, replace, token));

    private static async Task<IResult> SaveAsync(IFormFile file, CancellationToken cancellationToken,
        Func<EmployeePhoto, CancellationToken, Task<EmployeePhotoSaveResult>> savePhoto)
    {
        if (file.Length is < 1 or > DocumentSigningImage.MaximumBytes)
            return Results.BadRequest(new { error = "Upload one PNG or JPEG photo of up to 2 MB." });

        await using var buffer = new MemoryStream((int)file.Length);
        await file.CopyToAsync(buffer, cancellationToken);
        DocumentSigningImageData image;
        try { image = DocumentSigningImage.Validate(buffer.ToArray(), "photo"); }
        catch (InvalidOperationException exception) { return Results.BadRequest(new { error = exception.Message }); }

        EmployeePhotoSaveResult result;
        try
        {
            result = await savePhoto(new EmployeePhoto(image.Bytes, image.ContentType), cancellationToken);
        }
        catch (MySqlException error) when (PhotoStorageMissing(error))
        {
            return Results.Json(new { error = "Profile photo storage is not configured yet." }, statusCode: StatusCodes.Status503ServiceUnavailable);
        }
        return result switch
        {
            EmployeePhotoSaveResult.Saved => Results.Ok(new { hasPhoto = true }),
            EmployeePhotoSaveResult.AlreadyExists => Results.Conflict(new { error = "A profile photo has already been uploaded." }),
            EmployeePhotoSaveResult.PhotoNotFound => Results.NotFound(new { error = "The profile photo no longer exists. Refresh the profile and upload a photo." }),
            EmployeePhotoSaveResult.ManagerChanged => ManagerChanged(),
            EmployeePhotoSaveResult.Forbidden => Results.StatusCode(StatusCodes.Status403Forbidden),
            _ => Results.NotFound(new { error = "Employee profile was not found." })
        };
    }

    private static bool PhotoStorageMissing(MySqlException error) => EmployeeRepository.IsEmployeePhotoStorageMissing(error)
        || EmployeeRepository.IsReportingManagerPhotoStorageMissing(error);
}
